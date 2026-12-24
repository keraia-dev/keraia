# SPDX-License-Identifier: Apache-2.0
"""Audits counted again (8.1), samples (8.6) and exact bounds (8.7). There is no floating-point number here."""

from collections import Counter
from functools import cache
from math import comb

from . import jcs
from .bundle import Bundle
from .data import constant
from .history import History, technical

STEPS = 10_000
MOST_PROBES = 10_000


@cache
def upper(seen: int, total: int, share: int) -> int:
    """U(x, n, 1/share) in steps of 1/10,000."""
    if seen >= total:
        return STEPS
    ways = [comb(total, count) for count in range(seen + 1)]
    low, high = 0, STEPS
    while low < high:
        middle = (low + high) // 2
        if _chance(ways, seen, total, middle) * share <= STEPS ** total:
            high = middle
        else:
            low = middle + 1
    return low


def _chance(ways: list, seen: int, total: int, step: int) -> int:
    """P(x, n, p) · 10000^n for p = step/10000."""
    rest, steps = STEPS - step, [1]
    for _ in range(seen):
        steps.append(steps[-1] * step)
    found, power = 0, rest ** (total - seen)
    for count in range(seen, -1, -1):
        found += ways[count] * steps[count] * power
        power *= rest
    return found


def shown(step: int) -> str:
    return f"{step // STEPS}.{step % STEPS:04}"


def interval(caught: int, total: int) -> tuple:
    """The 95% interval of a share, rounded outwards."""
    if not total:
        return shown(0), shown(STEPS)
    return shown(STEPS - upper(total - caught, total, 40)), shown(upper(caught, total, 40))


def residual(errors: int, reviewed: int) -> str | None:
    """How many errors the statements that nobody reviewed can have, with 95% confidence."""
    return shown(upper(errors, reviewed, 20)) if reviewed else None


# ---- 8.6

def seed_of(completed: str, ir: str) -> str:
    return jcs.digest([completed, ir])


def draw(seed: str, population: list, size: int) -> list:
    """The drawn claims, in the order of the population."""
    keys = sorted((jcs.digest([seed, ref["claim"], ref["version"]]), at) for at, ref in enumerate(population))
    taken = {at for _, at in keys[:size]}
    return [ref for at, ref in enumerate(population) if at in taken]


def size_of(population: int, wanted: int, first: tuple | None) -> int:
    """`first` are the sizes of the first draw and of its population."""
    if first is None:
        return max(1, wanted)
    drawn, whole = first
    return max(1, -(-population * drawn // whole))


# ---- 8.1

def verdicts(bundle: Bundle, start: dict, end: dict) -> dict:
    """The last verdict on each claim of an audit, whoever gave it."""
    wanted, found = {(ref["claim"], ref["version"]) for ref in start["data"]["claims"]}, {}
    for event in bundle.index.of("M-SUPPORT-AUDIT"):
        target = event["data"]["target"]
        key = target.get("claim"), target.get("version")
        if start["seq"] < event["seq"] < end["seq"] and key in wanted:
            found[key] = event
    return found


def tried(bundle: Bundle, audit: str) -> list:
    """All probes of an audit."""
    return [event for event in bundle.index.of("probe.recorded") if event["data"]["audit"] == audit]


def probes(bundle: Bundle, start: dict, end: dict) -> list:
    """The probes of an audit that count: distortions of statements that the auditor did not refuse as they were."""
    refused = {key for key, event in verdicts(bundle, start, end).items() if event["data"]["verdict"] == "fail"}

    def counts(about: dict) -> bool:
        return about["kind"] not in ("opposite", "context") and not about.get("control") and not (
            about["kind"] in constant("document.verdicts.TURNED") and (about["of"]["claim"], about["of"]["version"]) in refused)
    return [event for event in tried(bundle, start["data"]["audit"]) if counts(event["data"])]


def _failed(events: list) -> int:
    return sum(event["data"]["verdict"] == "fail" for event in events)


def counted(bundle: Bundle, start: dict, end: dict) -> dict:
    """What `audit.completed` has to say, but for the interval."""
    asked, found, every = start["data"], verdicts(bundle, start, end), tried(bundle, start["data"]["audit"])
    said = Counter(event["data"]["verdict"] for event in found.values())
    passed = [event for key, event in found.items() if _checker_passed(bundle, key, event, end)]
    controls, counting = [event for event in every if event["data"].get("control")], probes(bundle, start, end)
    complete = len(found) == len({(ref["claim"], ref["version"]) for ref in asked["claims"]}) and sum(event["data"]["kind"] != "opposite" for event in every) >= asked["probes"]
    return {
        "verdicts": {name: said[name] for name in ("pass", "fail", "inconclusive")}, "outcome": "completed" if complete else "aborted",
        "gap": {"checkerPassed": len(passed), "auditorFailed": _failed(passed)}, "probes": {"total": len(counting), "caught": _failed(counting)},
        "controls": {"total": len(controls), "failed": _failed(controls)} if controls else None,
    }


def check_audits(bundle: Bundle, add) -> None:
    ends = {}
    for event in bundle.index.of("audit.completed"):
        ends.setdefault(event["data"]["audit"], []).append(event)
    for start in bundle.index.of("audit.started"):
        for end in ends.get(start["data"]["audit"], ()):
            _check_audit(bundle, start, end, add)
            bundle.tick(end["seq"])


def _check_audit(bundle: Bundle, start: dict, end: dict, add) -> None:
    about = end["data"]
    caught, total = about["probes"]["caught"], about["probes"]["total"]
    said = about | {"probes": {"total": total, "caught": caught}}
    for name, value in counted(bundle, start, end).items():
        if said.get(name) != value:
            add("counts_differ", seq=end["seq"], detail=f"{name}: {jcs.dumps(value)}")
    if total > MOST_PROBES:
        add("interval_differs", "opens", seq=end["seq"], detail="too many probes to compute it")
        return
    low, high = interval(caught, total)
    if (about["probes"]["low"], about["probes"]["high"]) != (low, high):
        add("interval_differs", seq=end["seq"], detail=f"{low} to {high}")


def _checker_passed(bundle: Bundle, key: tuple, verdict: dict, end: dict) -> bool:
    history = bundle.history(verdict.get("session"), end["seq"])
    return any(other["data"]["code"] == "M-SUPPORT-CHECK" and other["data"]["verdict"] == "pass" for other in history.results(key))


# ---- the auditor in office

def catch_rate(bundle: Bundle, history: History) -> tuple:
    """Caught and all probes of the audits that count, and the actor that answered in them."""
    audits = []
    for start, end in history.audits:
        if not end or end["data"]["outcome"] != "completed":
            continue
        claims = {(ref["claim"], ref["version"]) for ref in start["data"]["claims"]}
        answers = [event for event in bundle.index.of("M-SUPPORT-AUDIT") if start["seq"] < event["seq"] < end["seq"] and not technical(event)
                   and (event["data"]["target"].get("claim"), event["data"]["target"].get("version")) in claims]
        answers += [event for event in tried(bundle, start["data"]["audit"]) if event["data"]["verdict"] != "inconclusive"]
        first = min(answers, key=lambda event: event["seq"], default=None)
        audits.append((jcs.dumps(first["actor"]) if first else None, first and first["actor"], probes(bundle, start, end)))
    last = next((entry for entry in reversed(audits) if entry[0]), None)
    if not last:
        return 0, 0, None
    found = [event for name, _, counting in audits if name == last[0] for event in counting]
    return _failed(found), len(found), last[1]


def reaches(caught: int, total: int, rate: str) -> bool:
    """caught/total >= rate, compared exactly."""
    whole, _, decimals = rate.partition(".")
    return total > 0 and caught * 10 ** len(decimals) >= int(whole + decimals) * total

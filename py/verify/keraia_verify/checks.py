# SPDX-License-Identifier: Apache-2.0
"""The content of claims and the checks of class D about them (A.3, A.8)."""

import re
from functools import cached_property, lru_cache
from typing import NamedTuple

from . import cm, jcs, lint, numbers, places, segments, sentences
from .data import constant
from .history import Fragment, History, Version, first_verdict, verifier
from .pattern import named, pattern
from .sentences import GEORGIAN, Sentences
from .uni import is_nfc, tidy

OBJECT = "\uFFFC"
_ABBREVIATED = pattern(r"(?:^|[^\p{L}])(?:et|refs?|cf|vs)\.$", "iu")
# The classes Pc and Pd, which `unicode.json` does not list.
_JOINING = (r"_\u203f\u2040\u2054\ufe33\ufe34\ufe4d-\ufe4f\uff3f" r"\-\u058a\u05be\u1400\u1806\u2010-\u2015\u2e17\u2e1a\u2e3a\u2e3b\u2e40\u2e5d\u301c\u3030\u30a0"
            r"\ufe31\ufe32\ufe58\ufe63\uff0d\u{10d6e}\u{10ead}")
_BEGINS_INSIDE = (pattern(r"^(?:\p{N}|al(?!\p{L}))", "iu"), pattern(rf"^(?![{GEORGIAN}])\p{{Ll}}{{2,}}(?![\p{{L}}\p{{M}}\p{{N}}{_JOINING}'\u2019/])", "u"))
_MORE_THAN_A_TOPIC = pattern(rf"[{re.escape(constant('document.derive.STOPS'))}][)\]]* ", "u")
_PHRASE = pattern(r'(?<=^|[\s(+-])"([^"]+)"(?=$|[\s)])', "gu")
_RELATIONS = {"quote": "quotes", "value": "value", "cite": "supportedBy"}


class Result(NamedTuple):
    verdict: str
    reason: str | None = None
    flags: tuple = ()
    runs: list | None = None
    numbers: list | None = None


class Unknown(Exception):
    """A text that this needs is not in the bundle. What is certain without it stands in `verdict` and `flags`."""

    def __init__(self, verdict: str | None = None, flags: tuple | None = None):
        super().__init__(verdict)
        self.verdict, self.flags = verdict, flags


PASS = Result("pass")


def _fail(reason) -> Result:
    return Result("fail", reason) if reason else PASS


@lru_cache(64)
def _masked(text: str, structure: str) -> str:
    return segments.masked(text, jcs.parse(structure.encode("utf-8")))


class Claims:
    """What A.3 and A.8 say about one version of a claim, seen from an event behind it."""

    def __init__(self, history: History, version: Version, before: History):
        """`before` is the history up to the event of the version itself."""
        self.history, self.version, self.before = history, version, before
        self.data, self.kind = version.data, version.data["kind"]
        try:
            self.line, self.refused = cm.parse(self.data["cm"]), None
        except cm.Refused as error:
            self.line, self.refused = None, error.reason

    # ---- evidence

    def fragment(self, evidence: dict) -> Fragment | None:
        return self.history.fragments.get(evidence["fragment"])

    def fragments(self) -> list:
        return [found for evidence in self.data["evidence"] if (found := self.fragment(evidence))]

    def text(self, fragment: Fragment) -> str:
        """The text of a fragment. Raises Unknown if the bundle does not have it."""
        whole = self.history.index.store.text(fragment.text)
        if whole is None:
            raise Unknown
        return whole[fragment.start:fragment.end]

    def _structure(self, fragment: Fragment) -> dict:
        """The structure of the text of a fragment. Raises Unknown if the bundle does not have it."""
        found = None
        for event in self.history.anywhere("snapshot.extracted"):
            about = event["data"]
            if about["snapshot"] == fragment.snapshot and about["outcome"] == "ok" and about["text"]["sha256"] == fragment.text and event["seq"] < fragment.seq:
                found = about["structure"]["sha256"]
        if found is None:  # `fragments_differ` tells that nothing took this text from the snapshot.
            return {"pages": [], "sections": [], "references": None, "citations": []}
        structure = self.history.index.store.json(found)
        if not structure:
            raise Unknown
        return structure

    def _tokens(self, fragment: Fragment) -> tuple:
        """The tokens of a fragment, in which markers of citations and numbers of headings are none."""
        return numbers.read(_masked(self.history.index.store.text(fragment.text), jcs.dumps(self._structure(fragment)))[fragment.start:fragment.end])[0]

    def place(self, evidence: dict):
        """The span of the anchor in the fragment, or a reason. Raises Unknown if its text is missing."""
        fragment, quoted = self.fragment(evidence), evidence["relation"] == "quotes"
        if quoted and fragment.facts.get("access") == "metadata":
            return "cut_sentence"
        text = self.text(fragment)
        if evidence["relation"] == "value":
            return places.locate_value(text, self._tokens(fragment), evidence["anchor"].get("exact", ""), evidence.get("within"))
        found = places.locate(text, evidence["anchor"])
        if quoted and not isinstance(found, str) and not self._is_whole(fragment, fragment.start + found[0], fragment.start + found[1]):
            return "cut_sentence"
        return found

    def _is_whole(self, fragment: Fragment, start: int, end: int) -> bool:
        return Sentences(self.history.index.store.text(fragment.text), self._structure(fragment)).whole(start, end)

    def sources(self) -> list:
        """The canonical sources of the evidence, each once."""
        return list(dict.fromkeys(self.history.canonical(fragment.facts["source"]) for fragment in self.fragments() if fragment.facts))

    def authors(self) -> list:
        return [name for source in self.sources() for name in self.history.authors(source)]

    # ---- the content

    def _targets(self) -> list:
        """Every handle of the line with its target and the first position at which it was issued, in the order of the format."""
        handles = [piece["handle"] for piece in self.line.content if piece["t"] != "text"] + self.line.traces + self.line.premises
        return [(handle, *self.history.handles.get(handle, (None, None))) for handle in handles]

    def topic(self) -> str:
        return tidy("".join(piece["s"] for piece in self.line.content).removesuffix("."))

    def content(self, strict: bool = True) -> dict | None:
        """The content that follows from the line. None if a condition of A.3 is not met.
        What a missing text would tell is taken from the record; if not `strict`, so is the place of an anchor that has a reason (A.3)."""
        if self._broken:
            return None
        targets = {handle: target for handle, target, _ in self._targets()}
        record, nodes, evidence = self.data["evidence"], [], []
        for piece in self.line.content:
            if piece["t"] == "text":
                nodes.append({"t": "text", "s": piece["s"]})
                continue
            if len(evidence) >= len(record):
                return None
            known = record[len(evidence)]
            nodes.append({"t": piece["t"], "evidence": known["id"]})
            entry = {"id": known["id"], "fragment": targets[piece["handle"]]["fragment"], "relation": _RELATIONS[piece["t"]]}
            entry |= {name: piece[name] for name in ("anchor", "within") if name in piece}
            evidence.append(entry)
            if "anchor" not in entry:
                continue
            fragment, copied = self.fragment(entry), not strict
            try:
                place = self.place(entry)
            except Unknown:
                place, copied = None, copied or not self._contradicts(known, fragment)
            if type(place) is tuple:
                entry["span"] = {"start": fragment.start + place[0], "end": fragment.start + place[1]}
                entry["quote"] = self.text(fragment)[place[0]:place[1]]
            elif copied:
                entry |= {name: known[name] for name in ("span", "quote") if name in known}
        found = {"kind": self.line.kind, "evidence": evidence}
        traces = list(dict.fromkeys(targets[handle]["trace"] for handle in self.line.traces))
        premises = list(dict.fromkeys(targets[handle]["claim"] for handle in self.line.premises))
        if self.line.kind == "absence":
            nodes = [{"t": "absence", "traces": traces, "topic": self.topic()}]
        found["ir"] = nodes
        if traces:
            found["traces"] = traces
        if premises:
            found["premises"] = premises
        found["line"] = jcs.digest([self.version.claim.place["document"], sorted({entry["fragment"] for entry in evidence})])
        return found

    def grammar(self) -> dict:
        """The reasons of D-KIND, D-HANDLE and D-READ-ORDER."""
        found = dict(self._broken)
        if self.content(strict=False) != self.version.content:
            found.setdefault("D-KIND", "malformed_line")
        return found

    @cached_property
    def _broken(self) -> dict:
        """The first reason of each check for which a condition of A.3 is not met."""
        if self.line is None:
            return {"D-HANDLE" if self.refused == "wrong_handle_kind" else "D-KIND": self.refused}
        found, line, claim = {}, self.line, self.version.claim

        def fails(code: str, reason: str) -> None:
            found.setdefault(code, reason)
        if claim.heading and line.kind != "authorial":
            fails("D-KIND", "wrong_markers")
        if not self._well_formed():
            fails("D-KIND", "malformed_line")
        targets = self._targets()
        for handle, target, first in targets:
            if target is None:
                fails("D-HANDLE", "unknown_handle")
            elif target["kind"] != constant("document.derive.KIND_OF")[handle[0]]:
                fails("D-HANDLE", "wrong_handle_kind")
            elif first >= self.version.seq:
                fails("D-READ-ORDER", "not_read_before")
            elif not self._recorded_before(target):
                fails("D-HANDLE", "unknown_handle")
        if line.kind == "quote":
            at = next(at for at, piece in enumerate(line.content) if piece["t"] == "quote")
            before, behind = (tidy("".join(piece["s"] for piece in part)) for part in (line.content[:at], line.content[at + 1:]))
            if before or behind not in ("", "."):
                fails("D-KIND", "malformed_line")
        elif line.kind == "absence":
            searches = [self.history.searches[target["trace"]]["data"] for _, target, _ in targets
                        if target and target["kind"] == "search" and target["trace"] in self.history.searches]
            of_web = [any(registry.startswith("web:") for registry in search["registries"]) for search in searches]
            if any(of_web):
                fails("D-KIND", "web_trace")
            if any(not web and not search["results"] for web, search in zip(of_web, searches)):
                fails("D-KIND", "missing_trace")
        elif line.kind == "inference":
            for _, target, _ in targets:
                premise = self.before.claims.get(target["claim"]) if target and target["kind"] == "claim" else None
                if premise is None or premise.heading or premise.state != "active":
                    fails("D-KIND", "inactive_premise")
        return found

    def _well_formed(self) -> bool:
        """Whether a line begins and ends like a sentence, and has not too many of them."""
        pieces = self.line.content
        if self.line.kind == "absence":
            return not _MORE_THAN_A_TOPIC.test(self.topic())
        if self.version.claim.heading or self.line.kind == "quote":
            return True
        texts = [text for piece in pieces if piece["t"] == "text" and (text := tidy(piece["s"]))]
        if texts and (not named("document.derive.ENDS").test(texts[-1]) or _ABBREVIATED.test(texts[-1])):
            return False
        if pieces and pieces[0]["t"] == "text" and any(begins.test(tidy(pieces[0]["s"])) for begins in _BEGINS_INSIDE):
            return False
        return sentences.count("".join(piece["s"] if piece["t"] == "text" else OBJECT for piece in pieces)) <= constant("document.derive.MOST_SENTENCES")

    def _recorded_before(self, target: dict) -> bool:
        if target["kind"] == "fragment":
            found = self.history.fragments.get(target["fragment"])
            return found is not None and found.seq < self.version.seq
        if target["kind"] == "search":
            found = self.history.searches.get(target["trace"])
            return found is not None and found["seq"] < self.version.seq
        if target["kind"] == "claim":
            return target["claim"] in self.before.claims
        return True

    # ---- the sentence

    def sentence(self) -> tuple:
        """The text of a claim, the ranges of the values the kernel put into it, and the typed pieces."""
        by_id = {entry["id"]: entry for entry in self.data["evidence"]}
        text, values, typed = "", [], []
        for node in self.data["ir"]:
            if node["t"] in ("text", "absence"):
                piece = node["s"] if node["t"] == "text" else node["topic"]
                typed.append((len(text), piece))
            elif node["t"] == "value" and "quote" in by_id.get(node["evidence"], {}):
                piece = by_id[node["evidence"]]["quote"]
                values.append((len(text), len(text) + len(piece)))
            else:
                piece = OBJECT
            text += piece
        return text, values, typed

    def _searched(self) -> list:
        """What the agent typed into the searches of an absence."""
        found = []
        for trace in self.data.get("traces", ()):
            search = self.history.searches.get(trace)
            if search:
                found.append(_PHRASE.replace(search["data"]["query"], lambda match: f" {match[1]} "))
                found += [f"{name}: {value}" for name, value in sorted(search["data"]["filters"].items())]
        return found

    def _linted(self, whole: list, parts) -> Result:
        """The first finding in the sentence, or else in the searches."""
        if whole:
            return _fail(whole[0][0])
        for text in self._searched():
            found = parts(text)
            if found:
                return _fail(found[0][0])
        return PASS

    def evidence_numbers(self) -> list:
        """The numbers that a sentence of this claim may have."""
        if self.kind == "absence":
            return [pair for trace in self.data.get("traces", ()) if trace in self.history.searches
                    for pair in numbers.recorded(self.history.searches[trace]["data"]["query"])]
        found, waiting, seen = [], [self.version], set()
        while waiting:
            version = waiting.pop(0)
            if version.key in seen:
                continue
            seen.add(version.key)
            for entry in version.data["evidence"]:
                fragment = self.history.fragments.get(entry["fragment"])
                found += [tuple(pair) for pair in fragment.part["numbers"]] if fragment else []
            if version is not self.version and version.data["kind"] == "absence":
                for trace in version.data.get("traces", ()):
                    found += numbers.recorded(self.history.searches[trace]["data"]["query"]) if trace in self.history.searches else []
            for premise in version.data.get("premises", ()):
                claim = self.history.claims.get(premise)
                current = [other for other in claim.versions if other.seq < version.seq] if claim else []
                waiting += current[-1:]
        return found

    def numbers(self, glossary) -> tuple:
        """The tokens and rows of the sentence under a glossary, without those inside one inserted value."""
        text, values, _ = self.sentence()

        def typed(found) -> list:
            return [entry for entry in found if not any(start <= entry.begin and entry.to <= end for start, end in values)]
        return tuple(map(typed, numbers.read(lint.mask(text, glossary))))

    def number_problems(self, glossary) -> list:
        """Every number that the evidence does not have: (reason, start, end), tokens before rows."""
        tokens, rows = self.numbers(glossary)
        evidence = [tuple(pair) for pair in self.evidence_numbers()]
        found = [(reason, token.start, token.end) for token in tokens if (reason := numbers.problem(token.text, token.unit, evidence))]
        return found + [("joined_number", row.start, row.end) for row in rows if numbers.problem(row.text, None, evidence)]

    def _numbers_fit(self, flags: tuple) -> Result:
        """D-NUM."""
        text, values, _ = self.sentence()
        glossary, evidence = self.history.glossary, [tuple(pair) for pair in self.evidence_numbers()]
        if numbers.differs(self.numbers(glossary)[0], evidence):
            flags += ("unit_differs",)
        if any(places.inside(text, border) for value in values for border in value):
            return Result("fail", "joined_number", flags)
        found = self.number_problems(glossary)
        return _fail(found[0][0] if found else None)._replace(flags=flags)

    # ---- the checks

    def result(self, code: str) -> Result | None:
        """What a check has to say, or None if it does not apply to this claim. Raises Unknown if a text is missing."""
        made = {"D-KIND": self._line, "D-HANDLE": self._line, "D-READ-ORDER": self._line}.get(code)
        if made:
            return None if code != "D-KIND" and self.kind == "authorial" else _fail(self.grammar().get(code))
        if code in ("D-MOVE", "D-QUOTE-LEN", "D-ANCHOR", "D-EVIDENCE-SECTION", "D-ACCESS", "D-SECONDARY", "D-SECTION") and self.kind not in ("quote", "paraphrase"):
            return None
        language = () if self.history.english else ("numerals_unchecked",)
        if code == "D-NUM":
            return None if self.kind == "authorial" else self._numbers_fit(language)
        if code in ("D-NUM-AUTHORIAL", "D-NUM-RUN"):
            if self.kind != "authorial":
                return None
            tokens = numbers.read(lint.mask(self.sentence()[0], self.history.glossary))[0]
            if code == "D-NUM-AUTHORIAL":
                return Result("fail", "digits_present", ("digits", *language)) if tokens else Result("pass", None, language)
            return self._runs(list(dict.fromkeys(token.text for token in tokens))) if tokens else None
        if code == "D-LINT-CITE":
            return self._linted(lint.citations(self.sentence()[0], self.authors(), self.kind == "authorial"), lambda text: lint.citations(text, ()))
        if code == "D-LINT-QUOTE":
            return self._linted(lint.quotations(self.sentence()[0], self.history.english), lambda text: lint.quotations(text, self.history.english))
        if code == "D-GLYPH":
            found = [entry for _, piece in self.sentence()[2] for entry in lint.glyphs(piece, self.history.english)]
            return self._linted(found, lambda text: lint.glyphs(text, self.history.english))
        return {"D-MOVE": self._move, "D-QUOTE-LEN": self._length, "D-ANCHOR": self._anchor, "D-EVIDENCE-SECTION": self._references,
                "D-ACCESS": self._access, "D-SECONDARY": self._secondary, "D-SECTION": self._section}[code]()

    def _line(self) -> None:
        raise NotImplementedError

    def _references(self) -> Result:
        return _fail("reference_list" if any(part.part.get("section", {}).get("kind") == "references" for part in self.fragments()) else None)

    def _secondary(self) -> Result:
        return _fail("secondary_citation" if any("secondary_citation" in part.part["flags"] for part in self.fragments()) else None)

    def _section(self) -> Result:
        return _fail("intro_or_related" if any("intro_or_related" in part.part["flags"] for part in self.fragments()) else None)

    def _access(self) -> Result:
        levels = [part.facts.get("access") for part in self.fragments()]
        if "metadata" in levels:
            return Result("inconclusive", "metadata_only")
        if "abstract" in levels and not self.history.policy["support"]["allow_abstract_support"]:
            return Result("inconclusive", "abstract_only")
        return PASS

    def _length(self) -> Result:
        limits = self.history.policy["release"]
        for entry in self.data["evidence"]:
            sizes = [len(part) for name in ("anchor", "within") if name in entry for part in places.parts_of(entry[name])]
            if "span" in entry:
                sizes.append(entry["span"]["end"] - entry["span"]["start"])
            if max(sizes, default=0) > limits["max_quote_chars"]:
                return _fail("quote_too_long")
        closed = {self.history.canonical(part.facts["source"]) for part in self.fragments() if part.facts and not part.facts["redistributable"]}
        for source in closed:
            if self._quoted(source) > limits["max_quoted_chars_per_source"]:
                return _fail("source_quota_exceeded")
        return PASS

    def _quoted(self, source: str) -> int:
        """How much of a source all claims together quote after this one."""
        spans, words = {}, set()
        versions = [version for claim in self.before.claims.values() for version in claim.versions] + [self.version]
        for version in versions:
            for entry in version.data["evidence"]:
                fragment = self.history.fragments.get(entry["fragment"])
                if not fragment or not fragment.facts or self.history.canonical(fragment.facts["source"]) != source:
                    continue
                if "span" in entry:
                    spans.setdefault(fragment.text, []).append((entry["span"]["start"], entry["span"]["end"]))
                elif "anchor" in entry:
                    words.update(places.parts_of(entry["anchor"]))
                if "within" in entry:
                    words.update(places.parts_of(entry["within"]))
        total = sum(map(len, words))
        for found in spans.values():
            reached = 0
            for start, end in sorted(found):
                total += max(0, end - max(start, reached))
                reached = max(reached, end)
        return total

    def _anchor(self) -> Result:
        flags = ("points_back",) if any(entry["relation"] == "quotes" and sentences.points_back(entry.get("quote", "")) for entry in self.data["evidence"]) else ()
        missing = False
        for entry in self.data["evidence"]:
            fragment, reason = self.fragment(entry), None
            if fragment is not None and "anchor" in entry:
                try:
                    if not self._broken:
                        place = self.place(entry)
                        reason = place if isinstance(place, str) else None
                    elif entry["relation"] == "quotes" and "span" in entry:
                        self.text(fragment)
                        reason = None if self._is_whole(fragment, entry["span"]["start"], entry["span"]["end"]) else "cut_sentence"
                except Unknown:
                    missing = True
            if reason is None and (fragment is None or self._contradicts(entry, fragment)):
                reason = "quote_mismatch"
            if reason and missing:
                raise Unknown("fail", flags)  # With the text there may have been another reason before this one.
            if reason:
                return Result("fail", reason, flags)
        if missing:
            raise Unknown(None, flags)
        return Result("pass", None, flags)

    def _contradicts(self, entry: dict, fragment: Fragment) -> bool:
        """Whether the record and its place cannot both be right."""
        quote, span, relation = entry.get("quote"), entry.get("span"), entry["relation"]
        if (relation == "quotes") != (self.kind == "quote"):
            return True
        if "anchor" not in entry:
            return span is not None or quote is not None or relation != "supportedBy"
        if span is None or quote is None or span["start"] >= span["end"] or span["start"] < fragment.start or span["end"] > fragment.end:
            return True
        if not is_nfc(quote) or len(quote) != span["end"] - span["start"]:
            return True
        try:
            here = self.text(fragment)[span["start"] - fragment.start:span["end"] - fragment.start]
        except Unknown:
            here = quote
        if quote != here:
            return True
        parts, words = places.parts_of(entry["anchor"]), tidy(here)
        return words != parts[0] if len(parts) == 1 else not (words.startswith(parts[0]) and words.endswith(parts[1]))

    def _refusals(self) -> list:
        """The paraphrases that no person wrote and the checker refused before this claim, with the number of its first verdicts that failed."""
        by_version = {}
        for event in self.before.of("M-SUPPORT-CHECK"):
            target = event["data"]["target"]
            if "claim" in target and "session" in event:
                by_version.setdefault((target["claim"], target["version"]), {}).setdefault(verifier(event), []).append(event)
        found = []
        for claim in self.before.claims.values():
            for version in claim.versions:
                if version.data["kind"] == "paraphrase" and not version.by_person and version.key in by_version:
                    fails = sum(first_verdict(events)["data"]["verdict"] == "fail" for events in by_version[version.key].values())
                    found += [(version, fails)] if fails else []
        return found

    def _move(self) -> Result:
        if self.kind != "paraphrase" or self.version.by_person:
            return PASS
        refusals, own, counts, totals = self._refusals(), self.history.passages(self.version), {}, {}
        for version, fails in refusals:
            line = self.history.passages(version)
            counts[line] = counts.get(line, 0) + fails
        for line in sorted((line for line in counts if line <= own), key=len):
            totals[line] = counts[line] + max((total for part, total in totals.items() if part < line), default=0)
        same = sum(fails for version, fails in refusals if version.bare == self.version.bare)
        if max(same, *totals.values(), 0) >= self.history.policy["support"]["max_attempts_per_line"]:
            return _fail("attempts_exhausted")
        return _fail("move_not_allowed" if own in counts else None)

    # ---- where the numbers of an authorial sentence come from

    def _first(self, ref: dict | None, wanted) -> int | None:
        """The least position in a file of `work/` at which one of the numbers stands."""
        return min((at for name, at in self._numbers_in(ref).items() if name in wanted), default=None)

    def _numbers_in(self, ref: dict | None) -> dict:
        """The numbers of a file of `work/`, each with its first position. A file that is none has none."""
        if ref is None:
            return {}
        content = self.history.index.store.content(ref)
        if content is None:
            raise Unknown
        return _numbers_of(content)

    def _runs(self, wanted: list) -> Result:
        runs, holding = [], {}
        for event in self.before.of("exec.completed"):
            about = event["data"]
            for ref in [about["stdout"], *(change["after"] for change in about["changed"] if change["after"])]:
                at = self._first(ref, wanted)
                if at is not None:
                    runs.append({"exec": about["run"], "blob": ref["sha256"], "offset": at})
                    for name in self._numbers_in(ref).keys() & set(wanted):
                        holding.setdefault(name, []).append(event["seq"])
        versions = self._work()
        elsewhere = [seq for seq, by, _, _ in versions if by == "elsewhere"]
        elsewhere += [event["seq"] for event in self.before.anywhere("workspace.observed") if "run" not in event["data"] and event["data"].get("changesOmitted")]
        commands = self.before.anywhere("exec.started")

        def origin(name: str) -> str:
            if name not in holding:
                return "number_not_in_run"
            first, last = min(holding[name]), max(holding[name])
            if any(event["seq"] < first and name in self._numbers_in(event["data"]["command"]) for event in commands):
                return "number_typed"
            if any(by == "typed" and seq < first and name in self._numbers_in(ref) and name not in self._numbers_in(before) for seq, by, ref, before in versions):
                return "number_typed"
            return "number_in_run" if any(seq <= last for seq in elsewhere) else "own_data"
        origins = {name: origin(name) for name in wanted}
        reason = next(name for name in ("number_typed", "own_data", "number_not_in_run", "number_in_run") if name in origins.values())
        flags = tuple(name for name in ("number_typed", "own_data") if name in origins.values())
        return Result("fail", reason, flags, runs or None, [{"number": name, "origin": found} for name, found in origins.items()])

    def _work(self) -> list:
        """The versions of all files in `work/` before the claim: (position, who made it, blob, blob of the version before)."""
        last, found = {}, []

        def add(seq: int, by: str, path: str, ref) -> None:
            if by == "elsewhere" and ref is None:
                last[path] = None
                return
            found.append((seq, by, ref, last.get(path)))
            last[path] = ref
        for event in self.before.anywhere("exec.completed", "workspace.observed", "workspace.written"):
            about, seq = event["data"], event["seq"]
            if event["type"] == "workspace.written":
                changes = [(about["path"], about["before"], about["blob"])]
                by = "typed" if about["by"] in ("ws_write", "ws_edit") else "restored"
            else:
                changes = [(change["path"], change["before"], change["after"]) for change in about["changed" if event["type"] == "exec.completed" else "changes"]]
                by = "elsewhere" if event["type"] == "workspace.observed" and "run" not in about else "command"
            for path, before, after in changes:
                if before is not None and before["sha256"] != (last.get(path) or {}).get("sha256"):
                    add(seq, "elsewhere", path, before)
                add(seq, by, path, after)
        return found

    def runs_fit(self, recorded: dict) -> bool:
        """Without the files of `work/`: whether a result of D-NUM-RUN can be one."""
        wanted = list(dict.fromkeys(token.text for token in numbers.read(lint.mask(self.sentence()[0], self.history.glossary))[0]))
        said = recorded.get("numbers", [])
        origins = [entry["origin"] for entry in said]
        known = {(event["data"]["run"], blob["sha256"]) for event in self.before.of("exec.completed")
                 for blob in [event["data"]["stdout"], *(change["after"] for change in event["data"]["changed"] if change["after"])]}
        reason = next((name for name in ("number_typed", "own_data", "number_not_in_run", "number_in_run") if name in origins), None)
        if (recorded["verdict"], recorded.get("reason")) == ("inconclusive", "text_unavailable"):
            return True
        return (recorded["verdict"] == "fail" and [entry["number"] for entry in said] == wanted and recorded.get("reason") == reason
                and recorded["flags"] == [name for name in ("number_typed", "own_data") if name in origins]
                and bool(recorded.get("runs")) == any(name != "number_not_in_run" for name in origins)
                and all((run["exec"], run["blob"]) in known for run in recorded.get("runs", ())))


@lru_cache(256)
def _numbers_of(content: bytes) -> dict:
    """Every number of a file with its first position, as text or as the cells of a table."""
    try:
        text = content.decode("utf-8")
    except UnicodeDecodeError:
        return {}
    if len(text) + sum(char > "\uFFFF" for char in text) > constant("document.view.LARGEST_WORK_FILE"):
        return {}
    found = {}
    cells = named("document.view.ROW").replace(text, lambda match: match[0].replace(",", "\n"))
    for read in {text, cells}:
        for token in numbers.read(read)[0]:
            found[token.text] = min(token.start, found.get(token.text, token.start))
    return found

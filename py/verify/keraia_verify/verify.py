# SPDX-License-Identifier: Apache-2.0
"""All steps in their order (section 9), and the answer."""

import os
import stat

from . import NAME, VERSION, archive, bag, chain, contents, head, jcs, redaction, report, statistics
from .archive import LimitExceeded, Stop, Unreadable
from .bundle import Bundle
from .claims import ClaimSteps, LabelStep
from .documents import DocumentStep
from .findings import STEPS, Findings
from .registries import Registries
from .release import Release
from .uni import UnknownCharacter

FORMAT = "keraia/verify@1"
ABOUT_DOCUMENTS = ("claims", "labels", "document", "statistics")
MOST_COPY = 1 << 30


class Refusal(Exception):
    """No verdict: exit code 3."""

    def __init__(self, code: str, detail: str):
        super().__init__(detail)
        self.code, self.detail = code, detail

    def shown(self) -> dict:
        return {"format": FORMAT, "verifier": {"name": NAME, "version": VERSION}, "exit": 3, "error": {"code": self.code, "detail": self.detail}}


class Verdict:
    """The answer, and what a program may print next to it."""

    def __init__(self):
        self.findings = Findings()
        self.digest = self.archive = self.head = self.recorded = None
        self.hidden, self.notes, self.unused = [], [], []

    @property
    def exit(self) -> int:
        return self.findings.exit()

    def shown(self) -> dict:
        shown, omitted = self.findings.listed()
        entries = self.head["guarantees"]["entries"] if self.head else []
        promises = [entry["id"] for entry in entries if entry["kind"] == "claim"]
        found = {
            "format": FORMAT, "verifier": {"name": NAME, "version": VERSION}, "exit": self.exit, "digest": self.digest, "archive": self.archive, "head": self.head,
            "steps": self.findings.steps(), "findings": shown, "omitted": omitted, "hidden": self.hidden,
            "ignoredCopies": self.unused or None, "recorded": self.recorded,
            "assurance": self.findings.assurance(promises, self.head and self.head["profile"]),
            "limits": [entry["id"] for entry in entries if entry["kind"] == "non_claim"],
        }
        return {name: value for name, value in found.items() if value is not None}


def _adder(findings: Findings, step: str):
    def add(code: str, effect: str | None = None, **where) -> None:
        findings.add(step, code, effect, **{name: value for name, value in where.items() if value is not None})
    return add


def _not_reached(findings: Findings, behind: str, only=STEPS) -> None:
    for step in STEPS[STEPS.index(behind) + 1:]:
        if step in only and step not in ("input", "online"):
            findings.skip(step, "not_checked", "not_reached")


def verify(path: str, given: str | None = None, copies=(), tick=lambda step, done=None: None) -> Verdict:
    """Checks an archive or a folder. `given` is the file that was checked, `copies` are files with texts that the bundle does not carry.
    Raises Refusal if there can be no verdict."""
    verdict = Verdict()
    findings = verdict.findings
    findings.skip("online", "not_applicable")
    if not given:
        findings.skip("input", "not_applicable")
    tick("container")

    def add_container(code, where, detail):
        _adder(findings, "container")(code, path=where, detail=detail)
    try:
        files = archive.open_bundle(path, add_container)
    except Unreadable as error:
        raise Refusal("unreadable", str(error)) from None
    verdict.archive = files.archive
    newer = head.newer_version(files)
    if newer:
        raise Refusal("unsupported_version", f"the bundle has the format {newer}; this verifier knows {', '.join(sorted(head.KNOWN))}")
    verdict.digest = bag.digest(files) if findings.outcome("container")[0] == "passed" else None
    archive.check_limits(files, add_container)
    try:
        _steps(verdict, files, given, copies, tick)
    except LimitExceeded as error:
        # Which blobs are read is known only behind the chain. The limit is one of the container all the same.
        verdict.findings = kept = Findings()
        kept.all, kept._ended = [finding for finding in findings.all if finding.step == "container"], {"online": findings._ended["online"]}
        verdict.digest = verdict.head = verdict.recorded = None
        verdict.hidden, verdict.notes = [], []
        add = _adder(kept, "container")
        add("limit_exceeded", path=error.path, detail=error.detail)
        _finish_unreached(kept, "container", given)
    except Stop:
        raise Refusal("unreadable", "the file became shorter while it was read") from None
    except OSError as error:
        raise Refusal("unreadable", error.strerror or str(error)) from None
    return verdict


def _finish_unreached(findings: Findings, behind: str, given) -> None:
    _not_reached(findings, behind)
    findings.skip("input", *(("not_checked", "not_reached") if given else ("not_applicable", None)))


def _steps(verdict: Verdict, files, given, copies, tick) -> None:
    findings = verdict.findings
    if findings.failed("container"):
        return _finish_unreached(findings, "container", given)
    tick("manifest")
    bag.check(files, _adder(findings, "manifest"))
    if findings.failed("manifest"):
        return _finish_unreached(findings, "manifest", given)
    bundle = Bundle(files, findings, lambda done: tick("chain", done))
    if not _chain(verdict, bundle, tick):
        return _finish_unreached(findings, "chain", given)
    verdict.head, verdict.hidden, verdict.recorded = bundle.head, redaction.hidden(bundle), chain.recorded(bundle.events)
    _add_copies(verdict, bundle, copies)
    profile = bundle.profile

    def run(step: str, work) -> None:
        tick(step)
        bundle.tick = lambda done=None: tick(step, done)
        try:
            work(_adder(findings, step))
        except UnknownCharacter as error:
            findings.all = [finding for finding in findings.all if finding.step != step]
            findings.skip(step, "not_checked", "unknown_character")
            verdict.notes.append(f"The step {step} was not done: {error}")
        except (AttributeError, LookupError, TypeError, ValueError):
            # Events may name what is hidden or was never there. Then the bundle is broken already, and what builds on it cannot be computed.
            # In a chain whose references are whole this is a defect of the program: no verdict.
            if step == "redaction" or not findings.failed("redaction"):
                raise
            findings.skip(step, "not_checked", findings.outcome("redaction")[1])
    run("redaction", lambda add: redaction.check(bundle, add))
    run("completeness", lambda add: redaction.check_end(bundle, add))
    run("blobs", lambda add: contents.check_blobs(bundle, add))
    run("derived", lambda add: contents.check_derived(bundle, add))
    run("registries", lambda add: Registries(bundle, add).run())
    for step, work in (("claims", lambda add: ClaimSteps(bundle, add).run()), ("labels", lambda add: LabelStep(bundle, add).run()),
                       ("document", lambda add: DocumentStep(bundle, add).run()), ("release", lambda add: _release(verdict, bundle, add)),
                       ("statistics", lambda add: statistics.check_audits(bundle, add))):
        if profile == "check-bib" or (step == "release" and profile != "release"):
            findings.skip(step, "not_applicable")
        else:
            run(step, work)
    run("report", lambda add: report.check(bundle, add))
    if given:
        if profile == "check-bib":
            run("input", lambda add: _input(bundle, given, add))
        else:
            findings.skip("input", "not_applicable")
    return None


def _chain(verdict: Verdict, bundle: Bundle, tick) -> bool:
    findings, add = verdict.findings, _adder(verdict.findings, "chain")
    tick("chain")
    bundle.events = chain.read(bundle.files, lambda code, seq, detail: add(code, seq=seq, detail=detail), lambda done: tick("chain", done))
    found = head.read(bundle.files, add)
    if not any(finding.step == "chain" and finding.code != "wrong_head" for finding in findings.all):
        chain.check_records(bundle.events, found and found["profile"], lambda code, seq, detail: add(code, seq=seq, detail=detail))
        if found:
            bundle.head = found
            head.check(bundle, add)
    return not findings.failed("chain")


def _release(verdict: Verdict, bundle: Bundle, add) -> None:
    release = Release(bundle, add)
    release.run()
    verdict.notes += release.notes()


def _input(bundle: Bundle, path: str, add) -> None:
    if _hash(path) != bundle.head["bibliography"]["file"]:
        add("other_file", detail="the checked file is another one")
    add("parser_missing", detail="this verifier has no parser for bibliographies")


def _hash(path: str) -> str:
    import hashlib
    digest = hashlib.sha256()
    try:
        with open(path, "rb") as file:
            if not stat.S_ISREG(os.fstat(file.fileno()).st_mode):
                raise Refusal("unreadable", "the file to compare with is no plain file")
            while chunk := file.read(1 << 20):
                digest.update(chunk)
    except OSError as error:
        raise Refusal("unreadable", f"the file to compare with: {error.strerror}") from None
    return "sha256:" + digest.hexdigest()


def _copies(paths):
    """The files that were named, and those in the folders that were."""
    for path in paths:
        if os.path.isdir(path):
            for folder, names, files in os.walk(path):
                names.sort()
                yield from (os.path.join(folder, name) for name in sorted(files))
        else:
            yield path


def _add_copies(verdict: Verdict, bundle: Bundle, copies) -> None:
    """Own copies of texts. One counts only if a missing blob has its hash (11.3)."""
    if not copies:
        return
    named = contents.named(bundle)
    for path in _copies(copies):
        try:
            with open(path, "rb") as file:
                about = os.fstat(file.fileno())
                if not stat.S_ISREG(about.st_mode) or about.st_size > MOST_COPY:
                    raise Refusal("unreadable", "a copy is no plain file of at most 1 GiB")
                data = file.read()
        except OSError as error:
            raise Refusal("unreadable", f"a copy: {error.strerror}") from None
        name = jcs.sha256(data)
        if name not in named:
            verdict.unused.append(path)
        elif name not in bundle.blobs:
            bundle.blobs.copies[name] = data

# SPDX-License-Identifier: Apache-2.0
"""What the steps share: the files, the chain, the blobs and the histories of a bundle."""

from bisect import bisect_left
from collections import OrderedDict
from functools import cached_property

from . import jcs
from .archive import Files, blob_path
from .chain import is_full
from .findings import Findings
from .history import History, Index

PRIVATE = ("chat", "work", "model_traffic")
SALT = 16
_KEPT = 64 << 20


class Blobs:
    """The blobs of a bundle, and texts that somebody added from own copies."""

    def __init__(self, files: Files):
        self.files, self.copies, self.missed = files, {}, set()
        self._texts, self._held = OrderedDict(), 0

    def __contains__(self, sha256: str) -> bool:
        return blob_path(sha256) in self.files or sha256 in self.copies

    def stored(self, sha256: str) -> bytes | None:
        """The bytes as they are stored. None if they are not there or are others than the name says."""
        path = blob_path(sha256)
        if path in self.files and self.files.sha256(path) == sha256:
            return self.files.read(path)
        if sha256 in self.copies:
            return self.copies[sha256]
        self.missed.add(sha256)
        return None

    def content(self, ref: dict) -> bytes | None:
        """The content behind a reference, without the salt of the private classes."""
        data = self.stored(ref["sha256"])
        return data[SALT:] if data is not None and ref["class"] in PRIVATE else data

    def text(self, sha256: str) -> str | None:
        """A public blob or the text of a source."""
        if sha256 in self._texts:
            self._texts.move_to_end(sha256)
            return self._texts[sha256]
        data = self.stored(sha256)
        if data is None:
            return None
        try:
            text = data.decode("utf-8")
        except UnicodeDecodeError:
            return None
        self._texts[sha256] = text
        self._held += len(text)
        while self._held > _KEPT and len(self._texts) > 1:
            self._held -= len(self._texts.popitem(last=False)[1])
        return text

    def json(self, sha256: str):
        """The value of a JSON blob, or None if it is not there or no JSON."""
        data = self.stored(sha256)
        try:
            return None if data is None else jcs.parse(data)
        except jcs.NotJson:
            return None


def _changes_claims(event: dict) -> bool:
    """Whether an event can change what a check about a claim says."""
    kind = event["type"]
    return not (kind == "check.recorded" and event["actor"]["kind"] == "kernel" and "claim" in event["data"]["target"]) and kind not in (
        "model.requested", "model.responded", "tool.called", "tool.completed", "assistant.visible", "input.received", "queue.item_created")


class Bundle:
    def __init__(self, files: Files, findings: Findings, tick=lambda what: None):
        self.files, self.findings, self.tick = files, findings, tick
        self.events, self.head = [], {}
        self.blobs = Blobs(files)
        self._histories = OrderedDict()

    @property
    def profile(self) -> str | None:
        return self.head.get("profile")

    @cached_property
    def index(self) -> Index:
        return Index(self.events, self.blobs)

    @cached_property
    def full(self) -> list:
        return [event for event in self.events if is_full(event)]

    @cached_property
    def by_hash(self) -> dict:
        return {event["hash"]: event for event in self.full}

    @cached_property
    def _turns(self) -> list:
        """The positions of the events after which another history begins."""
        return [event["seq"] for event in self.full if _changes_claims(event)]

    def history(self, session, until: int | None = None) -> History:
        """What a session knew before the event at `until`."""
        return self._history(session, len(self.events) if until is None else until)

    def history_for_claims(self, session, until: int) -> History:
        """The same for checks of claims, which most events do not concern. One history serves all checks behind a claim."""
        at = bisect_left(self._turns, until)
        return self._history(session, self._turns[at - 1] + 1 if at else 0)

    def _history(self, session, until: int) -> History:
        key = session, until
        if key not in self._histories:
            self._histories[key] = History(self.index, session, until)
            while len(self._histories) > 8:
                self._histories.popitem(last=False)
        self._histories.move_to_end(key)
        return self._histories[key]

    def built(self, build: str) -> dict | None:
        return next((event for event in reversed(self.index.of("document.built")) if event["data"]["build"] == build), None)

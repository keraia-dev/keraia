# SPDX-License-Identifier: Apache-2.0
"""The step `document`: the IR and the files of every build, made again (A.11, Annex C)."""

from . import jcs
from .builder import Build
from .bundle import Bundle
from .claims import LABEL
from .labels import Labels

CHECKED = ("D-ACCESS", "D-ANCHOR", "D-EVIDENCE-SECTION", "D-GLYPH", "D-HANDLE", "D-KIND", "D-LINT-CITE", "D-LINT-QUOTE", "D-MOVE", "D-NUM", "D-NUM-AUTHORIAL", "D-NUM-RUN",
           "D-PREMISES", "D-QUOTE-LEN", "D-READ-ORDER", "D-SECONDARY", "D-SECTION")
# The algorithms of a build. With any other entry its files are not made again (Annex C).
ALGORITHMS = {name: f"{name}@1" for name in (*CHECKED, "builder", "cm", "label", "segment", "unicode-latex", "units")}


class DocumentStep:
    def __init__(self, bundle: Bundle, add):
        self.bundle, self.add = bundle, add

    def run(self) -> None:
        for event in self.bundle.index.of("document.built"):
            self._build(event)
            self.bundle.tick(event["seq"])
        if self.bundle.profile == "draft":
            self._head()

    def _build(self, event: dict) -> None:
        about, seq = event["data"], event["seq"]
        named = about["algorithms"]
        for name in sorted(named.keys() | ALGORITHMS.keys()):
            if named.get(name) != ALGORITHMS.get(name):
                self.add("other_algorithm", seq=seq, detail=named.get(name, f"no algorithm for {name} is named"))
                return
        history = self.bundle.history(about["branch"], seq)
        build = Build(history, Labels(history), about)
        if about["document"] != history.document or jcs.digest(build.ir) != about["ir"]["sha256"]:
            self.add("document_differs", seq=seq, detail="the document is not that of the history")
            return  # The files are those of another document.
        if history.start is None or about["policy"] != history.start["data"]["policy"]:
            self.add("build_differs", seq=seq, detail="policy")
        self._keys(build, seq)
        self._files(build, about, seq)

    def _keys(self, build: Build, seq: int) -> None:
        keys = [build.key(source) for source in build.cited]
        if not all(keys) or len(set(keys)) != len(keys):
            self.add("build_differs", seq=seq, detail="a cited work has no key of its own")

    def _files(self, build: Build, about: dict, seq: int) -> None:
        recorded, blobs = {entry["path"]: entry["content"] for entry in about["files"]}, self.bundle.blobs
        paths = [entry["path"] for entry in about["files"]]
        if paths != sorted(recorded, key=lambda path: path.encode("utf-16-be")):
            self.add("build_differs", seq=seq, detail="the list of files")
        sizes, unknown = [], False
        for path, content in sorted(build.files().items()):
            ref = recorded.pop(path, None)
            if ref is None:
                # review.tex may be missing if a text was not there at the time; nothing in the bundle says whether it was.
                if not (path in ("review.tex", "review-redacted.tex") and content is None):
                    self.add("build_differs", seq=seq, path=path, detail="missing")
                continue
            if content is None:
                self.add("text_missing", seq=seq, path=path)
                stored = blobs.stored(ref["sha256"])
                size = None if stored is None else _units(stored.decode("utf-8", "replace"))
            else:
                size = _units(content)
                if jcs.sha256(content.encode("utf-8")) != ref["sha256"]:
                    self.add("build_differs", seq=seq, path=path)
                if ref != self._reference(build, path, ref["sha256"]):
                    self.add("build_differs", seq=seq, path=path, detail="class or sources")
            unknown = unknown or size is None
            sizes.append({"path": path, "sha256": ref["sha256"], "bytes": size})
        for path in sorted(recorded):
            self.add("build_differs", seq=seq, path=path, detail="no file of this builder")
        self._report(build, about, sizes, unknown, seq)

    def _reference(self, build: Build, path: str, sha256: str) -> dict:
        if path != "review.tex" or not build.cited:
            return {"class": "public", "sha256": sha256}
        return {"class": "source_text", "sha256": sha256, "sources": sorted(build.cited, key=lambda name: name.encode("utf-16-be"))}

    def _report(self, build: Build, about: dict, sizes: list, unknown: bool, seq: int) -> None:
        report = build.report(sizes)
        if not unknown:
            if jcs.digest(report) != about["report"]["sha256"]:
                self.add("build_differs", seq=seq, detail="the build report")
            return
        # The length of a file whose text is not there, and the characters it needs, are taken from the report.
        recorded = self.bundle.blobs.json(about["report"]["sha256"])
        if type(recorded) is not dict:
            return
        lengths = {entry.get("path"): entry.get("bytes") for entry in recorded.get("files", ()) if type(entry) is dict}
        report["files"] = [entry | ({"bytes": lengths.get(entry["path"])} if entry["bytes"] is None else {}) for entry in sizes]
        if jcs.dumps(report) != jcs.dumps(recorded):
            self.add("build_differs", seq=seq, detail="the build report")

    def _head(self) -> None:
        """The last build of a draft against the end of the chain."""
        from .head import build_of
        event = build_of(self.bundle)
        about = event["data"]
        if about["algorithms"].get("label") != LABEL:
            return
        history = self.bundle.history(about["branch"])
        labels = Labels(history)
        build = Build(history, labels, about)
        if jcs.digest(build.ir) != about["ir"]["sha256"]:
            self.add("document_differs", seq=event["seq"], detail="the document has changed behind its last build")
        elif [labels.entry(version) for version in build.versions] != about["labels"]:
            self.add("document_differs", seq=event["seq"], detail="labels have changed behind its last build")


def _units(text: str) -> int:
    return len(text) + sum(char > "\uFFFF" for char in text)

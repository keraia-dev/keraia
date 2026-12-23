# SPDX-License-Identifier: Apache-2.0
"""The blobs a bundle has and has not (section 7), and the files that follow from the chain (section 4)."""

import hashlib
import re

from . import bag, jcs
from .archive import BLOBS, CRATE, EXCLUDED, HEAD, LEDGER, REPORT, blob_path
from .bundle import PRIVATE, SALT, Bundle
from .head import build_of, guarantees_differ

_SELECTED_BY = {"chat": "chat", "work": "work", "model_traffic": "modelTraffic"}
DERIVED = {
    "settings": ("project.initialized", "config.recorded", "policy.recorded", "glossary.updated"), "bibliography": ("bibliography.recorded",),
    "plans": ("document.created", "document.branch_selected", "plan.recorded", "plan.confirmed"),
    "sources": ("search.performed", "source.registered", "source.merged", "snapshot.stored", "snapshot.extracted", "bibkey.assigned"),
    "fragments": ("fragments.segmented",), "claims": ("claim.asserted", "claim.revised", "claim.retracted", "claim.parked", "claim.escalated"),
    "checks": ("check.recorded",), "probes": ("audit.started", "probe.recorded", "audit.completed"), "decisions": ("human.decided",),
    "releases": ("release.started", "release.gated", "release.sampled", "release.signed"),
}
_TYPES = {"json": "application/json", "jsonl": "application/jsonl", "html": "text/html", "tex": "application/x-tex", "sty": "application/x-tex", "bib": "application/x-bibtex"}
_MADE = ("Record of how this document was made and checked. A verifier for the format of the bundle repeats the checks without a network and without a model.")
_UNSIGNED = " It is a draft: nobody has signed it."
_BIBLIOGRAPHY = "Record of a check of a bibliography against registries. A verifier for the format of the bundle repeats the check without a network."
_LICENSE = "No license is stated for the bundle as a whole. Texts of sources stand under the licenses that are recorded with them in the ledger."
_PATH = re.compile(r"(?:sections/)?[a-z0-9-]+\.(?:tex|bib|sty)")


# ---- section 7

def refs(value):
    """Every reference to a blob, in the order of the keys in JCS, which is that of a line that has been read."""
    if type(value) is dict:
        if "class" in value and "sha256" in value:
            yield value
            return
        for entry in value.values():
            yield from refs(entry)
    elif type(value) is list:
        for entry in value:
            yield from refs(entry)


class Sharing:
    """Which blobs a bundle may have, and why not."""

    def __init__(self, bundle: Bundle):
        self.included = bundle.head.get("included", {})
        self.merges = {event["data"]["from"]: event["data"]["into"] for event in bundle.index.of("source.merged")}
        self.snapshots = {event["data"]["content"]["sha256"]: event["data"] for event in bundle.index.of("snapshot.stored")}
        self.by_source = {}
        for about in self.snapshots.values():
            self.by_source.setdefault(self._canonical(about["source"]), []).append(about["redistributable"])

    def _canonical(self, source: str) -> str:
        seen = {source}
        while source in self.merges and self.merges[source] not in seen:
            source = self.merges[source]
            seen.add(source)
        return source

    def _texts(self, sources: list) -> bool:
        return all(all(self.by_source.get(self._canonical(source), [False])) for source in sources)

    def refused(self, event: dict, ref: dict) -> str | None:
        """The reason why a reference does not let its blob in."""
        name = ref["class"]
        if name == "public":
            return None
        if name in PRIVATE:
            if not self.included.get(_SELECTED_BY[name]):
                return "not_selected"
            return None if name != "model_traffic" or self._texts(ref["sources"]) else "not_redistributable"
        if event["type"] in ("snapshot.stored", "snapshot.extracted", "fragments.segmented"):
            about = event["data"]
            snapshot = self.snapshots.get(about["content"]["sha256"] if event["type"] == "snapshot.stored" else about["snapshot"])
            allowed = bool(snapshot) and snapshot["redistributable"]
        else:
            allowed = self._texts(ref["sources"])
        return None if allowed else "not_redistributable"


def named(bundle: Bundle) -> dict:
    """Every blob that is named: its first reference, the event, and why it may not be there."""
    sharing, found = Sharing(bundle), {}
    for event in bundle.full:
        for ref in refs(event["data"]):
            first, seq, reason, secret = found.get(ref["sha256"], (ref, event["seq"], None, True))
            found[ref["sha256"]] = first, seq, reason or sharing.refused(event, ref), secret and ref["class"] in PRIVATE
    return found


def check_blobs(bundle: Bundle, add) -> None:
    files, known = bundle.files, named(bundle)
    there = {"sha256:" + name[len(BLOBS):].replace("/", "") for name in files.names() if name.startswith(BLOBS)}
    for name in sorted(there):
        path = blob_path(name)
        if files.sha256(path) != name:
            add("wrong_blob", path=path)
        elif name in known and known[name][0]["class"] in PRIVATE and files.entries[path].size < SALT:
            add("wrong_blob", path=path, detail="shorter than the 16 bytes before its content")
        if name not in known:
            add("blob_not_named", path=path)
    excluded = _excluded(bundle, add)
    lines = []
    for name in sorted(known):
        ref, seq, reason, secret = known[name]
        path, line = blob_path(name), jcs.dumps({"blob": ref, "reason": reason or ""})
        if reason and name not in there:
            lines.append(line)
        if name in there and name in excluded:
            add("wrong_exclusion", seq=seq, path=path, detail="it is there and excluded")
        elif name in there and reason:
            add("wrong_exclusion" if secret else "may_not_be_shared", seq=seq, path=path, detail=f"it is there: {reason}")
        elif name not in there and name not in excluded:
            add("blob_missing", seq=seq, path=path)
        elif name not in there and not reason:
            add("wrong_exclusion", seq=seq, path=path, detail="it has to be there")
        elif name not in there and excluded[name] != line:
            add("wrong_exclusion", seq=seq, path=path, detail="another reference or reason")
        if name not in there and not secret and excluded.get(name) == line and name not in bundle.blobs.copies:
            add("text_not_included", seq=seq, path=path)
    for name in sorted(excluded.keys() - known.keys()):
        add("wrong_exclusion", path=blob_path(name), detail="nothing names it")
    content = "".join(line + "\n" for line in lines).encode("utf-8")
    if (files.sha256(EXCLUDED) if EXCLUDED in files else jcs.sha256(b"")) != jcs.sha256(content) and not bundle.findings.failed("blobs"):
        add("wrong_exclusion", path=EXCLUDED, detail="another order or form")
    _check_licenses(bundle, add)


def _excluded(bundle: Bundle, add) -> dict:
    """The lines of `excluded.jsonl` by the hash of the blob."""
    from . import schema
    found = {}
    for number, line in enumerate(bundle.files.lines(EXCLUDED) if EXCLUDED in bundle.files else (), 1):
        try:
            value = jcs.parse_canonical(line.removesuffix(b"\n"))
        except (jcs.NotJson, jcs.NotCanonical):
            value = None
        if not line.endswith(b"\n") or not schema.valid("entities", "ExcludedBlob", value) or value["blob"]["sha256"] in found:
            add("wrong_exclusion", path=EXCLUDED, detail=f"line {number}")
            continue
        found[value["blob"]["sha256"]] = jcs.dumps(value)
    return found


def _check_licenses(bundle: Bundle, add) -> None:
    allowed = {name for event in bundle.index.of("policy.recorded") for name in event["data"]["policy"]["release"]["full_snapshot_licenses"]}
    for event in bundle.index.of("snapshot.stored"):
        about = event["data"]
        if about["redistributable"] and about["license"]["spdx"] not in allowed:
            add("may_not_be_shared", seq=event["seq"], source=about["source"], detail=f"the license is {about['license']['spdx']}")


# ---- section 4

def shown(event: dict) -> str:
    """The line of an event in a derived file."""
    return jcs.dumps({name: value for name, value in event.items() if name not in ("v", "prev", "command")}) + "\n"


def derived(bundle: Bundle) -> dict:
    """The hash of each derived file that has a line."""
    of, digests = {kind: name for name, kinds in DERIVED.items() for kind in kinds}, {}
    for event in bundle.full:
        if event["type"] in of:
            digests.setdefault(of[event["type"]], hashlib.sha256()).update(shown(event).encode("utf-8"))
    return {f"data/{name}.jsonl": "sha256:" + digest.hexdigest() for name, digest in digests.items()}


def document(bundle: Bundle, built: dict) -> dict:
    """The hash of each file below `document/`."""
    about = built["data"]
    found = {"data/document/ir.json": about["ir"]["sha256"], "data/document/build-report.json": about["report"]["sha256"]}
    for entry in about["files"]:
        if blob_path(entry["content"]["sha256"]) in bundle.files:
            found[f"data/document/{entry['path']}"] = entry["content"]["sha256"]
    return found


def crate(bundle: Bundle, title: str | None) -> bytes:
    """`ro-crate-metadata.json`."""
    said, profile = bag.labels(bundle.files), bundle.profile
    names = {"check-bib": "Check of a bibliography (audit bundle)", "draft": f"{title} (audit bundle of a draft)", "release": f"{title} (audit bundle)"}
    texts = {"check-bib": _BIBLIOGRAPHY, "draft": _MADE + _UNSIGNED, "release": _MADE}
    parts = [{"@id": name[5:], "@type": "File", "encodingFormat": _TYPES.get(name.rsplit(".", 1)[-1], "")}
             for name in bundle.files.names() if name.startswith("data/") and not name.startswith(BLOBS) and name != CRATE]
    if any(name.startswith(BLOBS) for name in bundle.files.names()):
        parts.append({"@id": "blobs/", "@type": "Dataset", "name": "Blobs, named by their SHA-256"})
    root = {"@id": "./", "@type": "Dataset", "conformsTo": {"@id": f"https://w3id.org/keraia/bundle/{bundle.head['format'].removeprefix('bundle@')}"},
            "name": names[profile], "description": texts[profile], "datePublished": said.get("Bagging-Date", ""), "identifier": said.get("External-Identifier", ""),
            "license": _LICENSE, "mainEntity": {"@id": "report.html"}, "hasPart": [{"@id": part["@id"]} for part in parts]}
    about = {"@id": "ro-crate-metadata.json", "@type": "CreativeWork", "about": {"@id": "./"}, "conformsTo": {"@id": "https://w3id.org/ro/crate/1.3"}}
    return jcs.encode({"@context": "https://w3id.org/ro/crate/1.3/context", "@graph": [about, root, *parts]})


def check_derived(bundle: Bundle, add) -> None:
    files, expected, title = bundle.files, derived(bundle), None
    if bundle.profile != "check-bib":
        built = build_of(bundle)
        expected |= document(bundle, built)
        ir = bundle.blobs.json(built["data"]["ir"]["sha256"])
        title = ir.get("title") if type(ir) is dict else None
        for entry in built["data"]["files"]:
            if not _PATH.fullmatch(entry["path"]):
                add("file_differs", seq=built["seq"], path=entry["path"], detail="no name for a file of a build")
    if guarantees_differ(bundle.head):
        add("file_differs", path=HEAD, detail="another list of guarantees")
    there = {name for name in files.names() if name.startswith("data/") and not name.startswith(BLOBS)} - {LEDGER, HEAD, REPORT, CRATE, EXCLUDED}
    for name in sorted(there | expected.keys()):
        if name not in there or name not in expected or files.sha256(name) != expected[name]:
            add("file_differs", path=name, detail="missing" if name not in there else "nothing gives it" if name not in expected else None)
    if files.sha256(CRATE) != jcs.sha256(crate(bundle, title)):
        add("file_differs", path=CRATE)

# SPDX-License-Identifier: Apache-2.0
"""The bag: tag files and manifests (section 3)."""

import re

from . import jcs
from .archive import HEAD, LEDGER, Files

BAGIT = b"BagIt-Version: 1.0\nTag-File-Character-Encoding: UTF-8\n"
MANIFEST, TAGS = "manifest-sha256.txt", "tagmanifest-sha256.txt"
_LINE = re.compile(r"([0-9A-Fa-f]{64})[ \t]+[*]?(.+)")
_SOFTWARE = re.compile(r"[^\s\x00-\x1f\x7f]+")
_DAY = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}")
_HASH = re.compile(r"sha256:[0-9a-f]{64}")


def digest(files: Files) -> str | None:
    """The digest of a bundle."""
    return files.sha256(TAGS) if TAGS in files else None


def manifest(names: dict) -> bytes:
    """The lines for files and their hashes."""
    return "".join(f"{names[name].removeprefix('sha256:')}  {name}\n" for name in sorted(names)).encode("ascii")


def _payload(files: Files) -> dict:
    return {name: files.sha256(name) for name in files.names() if name.startswith("data/")}


def _check_list(files: Files, path: str, expected: dict, add) -> None:
    data = files.read(path)
    if data == manifest(expected):
        return
    found, canonical = {}, True
    for line in data.decode("utf-8", "replace").split("\n")[:-1]:
        parts = _LINE.fullmatch(line)
        if not parts or parts.group(2) in found:
            canonical = False
            continue
        found[parts.group(2)] = "sha256:" + parts.group(1).lower()
    if not canonical or data != manifest(found):
        add("bad_tag_file", path=path)
    for name in sorted(found.keys() - expected.keys()):
        add("file_missing", path=name)
    for name in sorted(expected.keys() - found.keys()):
        add("file_not_listed", path=name)
    for name in sorted(found.keys() & expected.keys()):
        if found[name] != expected[name]:
            add("hash_mismatch", path=name)


def _facts(files: Files) -> tuple:
    """Version, date and hash of the label, as far as the chain and the head can be read. The steps that judge both come later."""
    version = date = name = None
    for line in files.lines(LEDGER):
        try:
            event = jcs.parse(line)
        except (jcs.NotJson, jcs.TooDeep):
            continue
        if type(event) is not dict:
            continue
        actor, time = event.get("actor"), event.get("ts")
        if type(actor) is dict and actor.get("kind") == "kernel" and type(actor.get("version")) is str:
            version = actor["version"]
        if type(time) is str:
            date = time[:10]
    try:
        head = jcs.parse(files.read(HEAD))
        about = head.get("bibliography" if head.get("profile") == "check-bib" else "document")
        name = about.get("file" if head.get("profile") == "check-bib" else "hash")
    except (jcs.NotJson, jcs.TooDeep, AttributeError):
        pass
    return version, date, name if type(name) is str else None


def info(version: str, date: str, name: str, payload: list) -> bytes:
    """`bag-info.txt`. `payload` are the sizes of the files below `data/`."""
    return (f"Bag-Software-Agent: keraia-kernel/{version}\nBagging-Date: {date}\nExternal-Identifier: {name}\n"
            f"Payload-Oxum: {sum(payload)}.{len(payload)}\n").encode("utf-8")


def labels(files: Files) -> dict:
    """What `bag-info.txt` says."""
    lines = files.read("bag-info.txt").decode("utf-8", "replace").split("\n")
    return dict(line.split(": ", 1) for line in lines if ": " in line)


def _check_info(files: Files, add) -> None:
    said, (version, date, name) = labels(files), _facts(files)
    # What cannot be computed is taken as it stands, if it has the right form.
    agent, day, own = said.get("Bag-Software-Agent", ""), said.get("Bagging-Date", ""), said.get("External-Identifier", "")
    if version is None and agent.startswith("keraia-kernel/") and _SOFTWARE.fullmatch(agent[14:]):
        version = agent[14:]
    if date is None and _DAY.fullmatch(day):
        date = day
    if name is None and _HASH.fullmatch(own):
        name = own
    sizes = [files.size(entry) for entry in files.names() if entry.startswith("data/")]
    if files.read("bag-info.txt") != info(version or "", date or "", name or "", sizes):
        add("bad_tag_file", path="bag-info.txt")


def check(files: Files, add) -> None:
    if files.read("bagit.txt") != BAGIT:
        add("bad_tag_file", path="bagit.txt")
    _check_info(files, add)
    _check_list(files, MANIFEST, _payload(files), add)
    _check_list(files, TAGS, {name: files.sha256(name) for name in ("bag-info.txt", "bagit.txt", MANIFEST)}, add)

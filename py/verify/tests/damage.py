# SPDX-License-Identifier: Apache-2.0
"""How every case of `conformance/damage.json` is done to a correct bundle.

`DAMAGE[id](profile, folder)` gives the damaged bundles: bytes of an archive, or the path of a folder that was made in `folder`.
"""

import copy
import io
import json
import os
import zipfile
import zlib

import material
from forge import GUARANTEES, KERNEL, Case, Memory, Redo, fresh, label, later, report, tag, ulid

from keraia_verify import archive, bag, chain, jcs, statistics
from keraia_verify.questions import Question

DAMAGE = {}
OTHER = "f" * 32
DENSE = "doi:10.1000/dense"


def case_of(name: str):
    def keep(function):
        DAMAGE[name] = function
        return function
    return keep


def base(profile: str) -> Case:
    return material.CASES[profile]()


def pack(files: dict) -> bytes:
    return archive.write_archive("test", files)


def manifests(case: Case, change) -> bytes:
    """Changes files, and makes the tag files right."""
    files = case.files()
    facts = bag._facts(Memory(files))
    change(files)
    try:
        facts = bag._facts(Memory(files))
    except (archive.LimitExceeded, LookupError, TypeError, ValueError):
        pass  # Nothing can be read from it any more, so the label stays.
    return pack(tag(files, *facts))


def derived(case: Case, change) -> bytes:
    """Changes files, and makes the tag files and the description right."""
    files = case.files()
    change(files)
    return pack(label(files, _title(files)))


def _title(files: dict) -> str | None:
    return json.loads(files["data/document/ir.json"])["title"] if "data/document/ir.json" in files else None


def of_head(change):
    def on(files):
        said = json.loads(files[archive.HEAD])
        change(said)
        files[archive.HEAD] = jcs.encode(said)
    return on


def of_lines(change):
    def on(files):
        lines = files[archive.LEDGER].split(b"\n")[:-1]
        files[archive.LEDGER] = change(lines) or b"".join(line + b"\n" for line in lines)
    return on


def replaced(name: str, before: str, after: str, count: int = -1):
    def on(files):
        assert before.encode() in files[name], (name, before)
        files[name] = files[name].replace(before.encode(), after.encode(), count)
    return on


def sealed(case: Case) -> bytes:
    return case.seal().pack()


def again(case: Case, *keep) -> Case:
    """Computes everything again. In a release a person then looks at what is drawn."""
    return material.finish(case, *keep) if case.profile == "release" else Redo(case, keep).run()


def redone(case: Case, *keep) -> bytes:
    return again(case, *keep).pack()


def checks(case: Case) -> list:
    return [event for event in case.events if event["type"] == "check.recorded" and "data" in event]


def of_claim(case: Case, words: str) -> dict:
    return next(event for event in case.events if event["type"] == "claim.asserted" and "data" in event and words in event["data"]["cm"])


# ---- the archive

def _records(files: dict) -> list:
    return [{"name": f"test/{name}".encode(), "data": files[name], "local": {}, "central": {}} for name in sorted(files, key=lambda name: name.encode())]


def _zip(records: list, front: bytes = b"", shift: int = 0, comment: bytes = b"", tail: bytes = b"") -> bytes:
    out, central, count = [front], [], 0
    for record in records:
        name, content = record["name"], record["data"]
        at = sum(map(len, out)) - len(front) + shift
        local, directory = archive.headers(name, zlib.crc32(content), len(content), record.get("at", at))
        heads = []
        for form, packed, changes in ((archive._LOCAL, local, record["local"]), (archive._CENTRAL, directory, record["central"])):
            fields = list(form.unpack(packed[:form.size]))
            for index, value in changes.items():
                if index != "name":
                    fields[index] = value
            heads.append(form.pack(*fields) + changes.get("name", name))
        record["place"] = at
        if not record.get("listed_only"):
            out += [heads[0], record.get("stored", content)]
        if not record.get("unlisted"):
            central.append(heads[1])
            count += 1
    directory = b"".join(central)
    start = sum(map(len, out)) - len(front) + shift
    return b"".join([*out, directory, archive._END.pack(b"PK\x05\x06", 0, 0, count, count, len(directory), start, len(comment)), comment, tail])


def _archive(name: str):
    """A damage that is done to the records of an archive."""
    def keep(change):
        def on(profile, folder):
            records = _records(base(profile).files())
            options = change(records) or {}
            return [_zip(records, **options)]
        DAMAGE[name] = on
        return change
    return keep


def _named(records: list, name: str) -> dict:
    return next(record for record in records if record["name"] == b"test/" + name.encode())


def _extra(name: bytes, content: bytes = b"x\n") -> dict:
    return {"name": name, "data": content, "local": {}, "central": {}}


def _sort(records: list) -> None:
    records.sort(key=lambda record: record["name"])


@case_of("ARC-01")
def _(profile, folder):
    return [base(profile).pack()[:-100]]


_archive("ARC-02")(lambda records: {"front": b"#" * 64})
_archive("ARC-03")(lambda records: {"front": b"#" * 64, "shift": 64})
_archive("ARC-04")(lambda records: {"tail": b"\0" * 16})
_archive("ARC-05")(lambda records: {"comment": b"ok"})


@_archive("ARC-06")
def _(records):
    record = _named(records, archive.LEDGER)
    press = zlib.compressobj(wbits=-15)
    record["stored"] = press.compress(record["data"]) + press.flush()
    record["local"] |= {3: 8, 7: len(record["stored"])}
    record["central"] |= {4: 8, 8: len(record["stored"])}


@case_of("ARC-07")
def _(profile, folder):
    found = []
    for first in (False, True):
        records = _records(base(profile).files())
        right = _named(records, archive.LEDGER)
        at = records.index(right)
        records.insert(at if first else at + 1, _extra(right["name"], right["data"].replace(b'"seq":1', b'"seq":7', 1)))
        found.append(_zip(records))
    return found


@_archive("ARC-08")
def _(records):
    records.append(_extra(b"test/data/Ledger/events.jsonl"))
    _sort(records)


@_archive("ARC-09")
def _(records):
    records.append(_extra(b"test/../outside.txt"))
    _sort(records)


@_archive("ARC-10")
def _(records):
    records.append(_extra(b"/tmp/outside.txt"))
    _sort(records)


@_archive("ARC-11")
def _(records):
    _named(records, archive.LEDGER)["name"] = b"test\\data\\ledger\\events.jsonl"
    _sort(records)


@_archive("ARC-12")
def _(records):
    record = _named(records, archive.LEDGER)
    record["name"] = record["name"].replace(b"test/", b"tesu/", 1)
    _sort(records)


@_archive("ARC-13")
def _(records):
    record = _named(records, archive.REPORT)
    record["local"]["name"] = record["name"].replace(b"report", b"repork")


@_archive("ARC-14")
def _(records):
    records.insert(3, _extra(b"test/data/hidden.txt") | {"unlisted": True})


@_archive("ARC-15")
def _(records):
    record = _named(records, archive.REPORT)
    _zip(records)
    records.insert(records.index(record) + 1, dict(record, name=b"test/data/report.html2", at=record["place"], listed_only=True))


@_archive("ARC-16")
def _(records):
    _named(records, archive.REPORT)["central"][15] = 0o120777 << 16


@_archive("ARC-17")
def _(records):
    record, date = _named(records, archive.REPORT), (2026 - 1980) << 9 | 1 << 5 | 1
    record["local"][5] = record["central"][6] = date


@_archive("ARC-18")
def _(records):
    records[0], records[1] = records[1], records[0]


@_archive("ARC-19")
def _(records):
    record = _named(records, archive.REPORT)
    record["local"] |= {7: 0xFFFFFFFF, 8: 0xFFFFFFFF}
    record["central"] |= {8: 0xFFFFFFFF, 9: 0xFFFFFFFF}


@case_of("ARC-20")
def _(profile, folder):
    return [manifests(base(profile), lambda files: files.update({"data/notes.txt": b"notes\n"}))]


@_archive("ARC-21")
def _(records):
    records.append(_extra(b"test/.DS_Store"))
    _sort(records)


def unpack(files: dict, folder) -> str:
    top = os.path.join(folder, "test")
    for name, content in files.items():
        path = os.path.join(top, name)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "wb") as file:
            file.write(content)
    return top


@case_of("ARC-22")
def _(profile, folder):
    top = unpack(base(profile).files(), folder)
    path = os.path.join(top, archive.LEDGER)
    os.rename(path, os.path.join(folder, "events.jsonl"))
    os.symlink(os.path.join(folder, "events.jsonl"), path)
    return [top]


@case_of("ARC-23")
def _(profile, folder):
    top = unpack(base(profile).files(), folder)
    os.remove(os.path.join(top, archive.REPORT))
    os.mkfifo(os.path.join(top, archive.REPORT))
    return [top]


@case_of("ARC-24")
def _(profile, folder):
    return [manifests(base(profile), lambda files: files.update({archive.LEDGER: files[archive.LEDGER] + b"x" * (9 << 20) + b"\n"}))]


@case_of("ARC-25")
def _(profile, folder):
    return [manifests(base(profile), lambda files: files.update({archive.HEAD: b"[" * 100_000}))]


@case_of("ARC-26")
def _(profile, folder):
    data = bytearray(base(profile).pack())
    data[data.index(b"<!doctype html>") + 3] ^= 1
    return [bytes(data)]


# ---- the bag

def _bag(name: str):
    """A damage that is done to the files, and nothing is put right."""
    def keep(change):
        def on(profile, folder):
            files = base(profile).files()
            change(files)
            return [pack(files)]
        DAMAGE[name] = on
        return change
    return keep


def _tags(files: dict) -> None:
    files["tagmanifest-sha256.txt"] = bag.manifest({name: jcs.sha256(files[name]) for name in ("bag-info.txt", "bagit.txt", "manifest-sha256.txt")})


def _blob(files: dict) -> str:
    return min(name for name in files if name.startswith(archive.BLOBS))


@_bag("BAG-01")
def _(files):
    files[archive.REPORT] = files[archive.REPORT][:-2] + bytes([files[archive.REPORT][-2] ^ 1]) + files[archive.REPORT][-1:]


_bag("BAG-02")(lambda files: files.pop(archive.REPORT))
_bag("BAG-03")(lambda files: files.pop(_blob(files)))
_bag("BAG-04")(lambda files: files.update({archive.blob_path(jcs.sha256(b"new")): b"new"}))


@_bag("BAG-05")
def _(files):
    before = jcs.sha256(files[archive.REPORT])[7:]
    files[archive.REPORT] += b"<!-- -->\n"
    replaced("manifest-sha256.txt", before, jcs.sha256(files[archive.REPORT])[7:])(files)


@_bag("BAG-06")
def _(files):
    lines = files["manifest-sha256.txt"].decode().split("\n")
    files["manifest-sha256.txt"] = "\n".join(line[:64].upper() + line[64:] for line in lines).encode()
    _tags(files)


def _info(name: str, field: str, change):
    @_bag(name)
    def _(files):
        lines = files["bag-info.txt"].decode().split("\n")
        at = next(at for at, line in enumerate(lines) if line.startswith(field + ": "))
        lines[at] = f"{field}: {change(lines[at][len(field) + 2:])}"
        files["bag-info.txt"] = "\n".join(lines).encode()
        _tags(files)


_info("BAG-07", "Payload-Oxum", lambda said: f"{int(said.split('.')[0]) + 1}.{said.split('.')[1]}")
_info("BAG-08", "External-Identifier", lambda said: said[:-1] + ("0" if said[-1] != "0" else "1"))
_info("BAG-09", "Bagging-Date", lambda said: "2027-01-01")


# ---- the chain

def _lines(name: str):
    def keep(change):
        DAMAGE[name] = lambda profile, folder: [manifests(base(profile), of_lines(change))]
        return change
    return keep


def _written(event: dict) -> bytes:
    return jcs.encode(event)


def _of(line: bytes) -> dict:
    return json.loads(line)


@_lines("CHAIN-01")
def _(lines):
    event = _of(lines[0])
    event["data"]["name"] += "x"
    lines[0] = _written(event)


@_lines("CHAIN-02")
def _(lines):
    event = _of(lines[0])
    event["data"]["name"] += "x"
    event["hash"] = chain.hash_of(event)
    lines[0] = _written(event)


@_lines("CHAIN-03")
def _(lines):
    del lines[2]


@_lines("CHAIN-04")
def _(lines):
    del lines[2]
    for at in range(2, len(lines)):
        event = _of(lines[at])
        event["seq"] = at
        event["hash"] = chain.hash_of(event)
        lines[at] = _written(event)


@_lines("CHAIN-05")
def _(lines):
    lines[2], lines[3] = lines[3], lines[2]


@_lines("CHAIN-06")
def _(lines):
    lines.insert(2, lines[2])


@_lines("CHAIN-07")
def _(lines):
    prev = "sha256:" + "0" * 64
    for at, line in enumerate(lines):
        event = _of(line) | {"prev": prev}
        event["hash"] = prev = chain.hash_of(event)
        lines[at] = _written(event)


_lines("CHAIN-08")(lambda lines: b"\n".join(lines))
_lines("CHAIN-09")(lambda lines: lines.insert(2, b""))
_lines("CHAIN-10")(lambda lines: b"".join(line + b"\r\n" for line in lines))


def _swap(before: bytes, after: bytes, at: int = 3):
    def on(lines):
        assert before in lines[at]
        lines[at] = lines[at].replace(before, after, 1)
    return on


_lines("CHAIN-11")(_swap(b'"seq":3', b'"seq": 3'))
_lines("CHAIN-12")(_swap(b'"seq":3,', b'"seq":3,"seq":3,'))
_lines("CHAIN-13")(_swap(b'"v":1}', b'"v":1e0}'))


@_lines("CHAIN-14")
def _(lines):
    lines[0] = b"\xef\xbb\xbf" + lines[0]


_lines("CHAIN-15")(_swap(b'"name":"', b'"name":"\xff', 0))


def _sealed(name: str, change):
    """A damage of the first events, with all hashes computed again. The other files stay as they were."""
    def on(profile, folder):
        case = base(profile)
        files = case.files()
        change(case)
        case.seal()
        files[archive.LEDGER] = b"".join(jcs.encode(event) + b"\n" for event in case.events).replace("\uE000".encode(), b"\\ud800")
        of_head(lambda said: said.update(head={"seq": case.events[-1]["seq"], "hash": case.events[-1]["hash"]}))(files)
        return [pack(tag(files, *bag._facts(Memory(base(profile).files()))))]
    DAMAGE[name] = on


_sealed("CHAIN-16", lambda case: case.events[0]["data"].update(name="desk\uE000"))
_sealed("CHAIN-17", lambda case: checks(case)[0].update(note="x"))
_sealed("CHAIN-18", lambda case: checks(case)[0].update(type="claim.approved"))


@_lines("CHAIN-19")
def _(lines):
    at = next(at for at, line in enumerate(lines) if b'"redacted":true' in line and b"audit.completed" in line)
    lines[at] = lines[at].replace(b"audit.completed", b"model.requested")


@_lines("CHAIN-20")
def _(lines):
    at = next(at for at, line in enumerate(lines) if b'"redacted":true' in line)
    lines[at] = lines[at].replace(OTHER.encode(), b"e" * 32)


def ended(profile: str) -> Case:
    """A document whose session has ended, also in a release."""
    case = base(profile)
    if profile == "release":
        material.end_and_go_on(case)
    return case


@case_of("CHAIN-21")
def _(profile, folder):
    case = ended(profile)
    case.find("session.ended")["data"]["counts"]["events"] -= 1
    return [sealed(case)]


@case_of("CHAIN-22")
def _(profile, folder):
    case = base(profile)
    case.find("search.performed")["doc"] = OTHER
    return [sealed(case)]


@case_of("CHAIN-23")
def _(profile, folder):
    case = base(profile)
    last = material.group(case, of_claim(case, "is better")["data"]["claim"])[-1]
    case.events.remove(last)
    return [sealed(case)]


@case_of("CHAIN-24")
def _(profile, folder):
    case = base(profile)
    first, second = (material.group(case, of_claim(case, words)["data"]["claim"])[1:] for words in ("is better", "never fails"))
    for event in second:
        event["command"]["key"] = first[0]["command"]["key"]
    return [sealed(case)]


@case_of("CHAIN-25")
def _(profile, folder):
    return [derived(base(profile), of_head(lambda said: said["head"].update(seq=said["head"]["seq"] - 1)))]


@_lines("CHAIN-26")
def _(lines):
    del lines[-10:]


# ---- what is hidden

def recovered(profile: str, **about) -> Case:
    case = base(profile)
    case.add("ledger.recovered", {"removedBytes": 3, "removedSha256": jcs.sha256(b"abc")} | about, at=1, doc=None)
    return again(case)


def alone(profile: str) -> Case:
    """A document in a project without another one, whose session goes on, so that no counts tell what is missing."""
    if profile == "release":
        return material.release(others=False)
    case = material.draft(others=False)
    case.events.pop()
    return case


@case_of("HIDE-01")
def _(profile, folder):
    case = recovered(profile)
    return [case.hide(case.find("ledger.recovered")).pack()]


@case_of("HIDE-02")
def _(profile, folder):
    case = ended(profile)
    return [case.hide(next(event for event in checks(case) if event["data"]["verdict"] == "fail")).pack()]


@case_of("HIDE-03")
def _(profile, folder):
    case = alone(profile)
    at = max(at for at, event in enumerate(case.events) if event["type"] == "audit.started")
    end = next(at for at, event in enumerate(case.events) if at > at - 1 and event["type"] == "audit.completed" and event["data"]["audit"] == case.events[at]["data"]["audit"])
    for event in case.events[at:end + 1]:
        del event["session"]
    Redo(case).run()
    return [case.hide(case.events[end]).pack()]


def _hides(name: str, kind: str, others: bool = True):
    def on(profile, folder):
        case = base(profile) if others else alone(profile)
        return [case.hide(case.find(kind)).pack()]
    DAMAGE[name] = on


_hides("HIDE-04", "human.decided", others=False)
_hides("HIDE-05", "policy.recorded")
_hides("HIDE-06", "source.registered", others=False)


@case_of("HIDE-07")
def _(profile, folder):
    case = base(profile)
    at = 1 + next(at for at, event in enumerate(case.events) if event["type"] == "input.received" and not chain.is_full(event))
    found = copy.deepcopy(next(event for event in checks(case) if event["data"]["code"] == "D-RETRACT"))
    found = case.add("check.recorded", found["data"] | {"verdict": "fail", "reason": "retracted"}, at=at, session=ulid(), doc=OTHER)
    case.hide(found)
    return [redone(case)]


@case_of("HIDE-08")
def _(profile, folder):
    case = alone(profile)
    claim = of_claim(case, "is better")
    claim["data"]["evidence"][0]["fragment"] = ulid()
    return [sealed(case)]


DAMAGE["HIDE-09"] = lambda profile, folder: [bibliography_with_stub(at) for at in (2, -2, -1)]


def bibliography_with_stub(at: int) -> bytes:
    case = base("check-bib")
    return case.hide(case.events[at]).pack()


@case_of("HIDE-10")
def _(profile, folder):
    case = base(profile)
    case.events.pop()
    return [case.pack()]


@case_of("HIDE-11")
def _(profile, folder):
    case = base(profile)
    case.events = case.events[:case.events.index(case.find("document.built")) + 1]
    return [case.pack()]


@case_of("HIDE-12")
def _(profile, folder):
    case = base(profile)
    session = case.find("session.started")["session"]
    for _ in range(10):
        case.add("input.received", {"text": case.blob("More.", "chat"), "mode": "queue", "origin": "user"}, session=session, actor=material.PERSON)
    return [sealed(case)]


@case_of("HIDE-13")
def _(profile, folder):
    return [recovered(profile, lost={"from": 1, "head": {"seq": 5, "hash": fresh()}}).pack()]


@case_of("HIDE-14")
def _(profile, folder):
    return [recovered(profile, unprovenEnd={"head": "missing"}).pack()]


@case_of("HIDE-15")
def _(profile, folder):
    case = alone(profile)
    case.hide(case.add("session.branched", {"document": "review"}, at=case.events.index(case.find("document.created")) + 1, session=ulid()))
    claim = reworded(case)
    return [case.hide(next(event for event in checks(case) if event["data"]["code"] == "D-NUM" and event["data"]["target"] == {"claim": claim, "version": 1})).pack()]


def reworded(case: Case) -> str:
    """Lets a statement that failed D-NUM be reworded before the document is built."""
    claim = of_claim(case, "It gains 77%")["data"]["claim"]
    material.revise(case, claim, "It gains something [[e:73w4h]].", case.events.index(case.find("document.built")))
    Redo(case).run()
    said = json.loads(case.blobs[case.find("document.built")["data"]["report"]["sha256"]])
    assert [(entry["claim"], [failed["code"] for failed in entry["failed"]]) for entry in said["withdrawn"]] == [(claim, ["D-NUM"])]
    return claim


# ---- the blobs

def _files(name: str, change, make=base, right=manifests):
    DAMAGE[name] = lambda profile, folder: [right(make(profile), change)]


def _public(files: dict) -> tuple:
    """A public blob that some event names, with its path."""
    for line in files[archive.LEDGER].splitlines():
        about = json.loads(line).get("data", {})
        ref = about.get("csl") or about.get("entries")
        if ref:
            return ref, archive.blob_path(ref["sha256"])
    raise LookupError


def _leave_out(ref: dict, reason: str):
    def on(files):
        del files[archive.blob_path(ref["sha256"])]
        lines = [*files.get(archive.EXCLUDED, b"").splitlines(), jcs.encode({"blob": ref, "reason": reason})]
        files[archive.EXCLUDED] = b"".join(line + b"\n" for line in sorted(lines, key=lambda line: json.loads(line)["blob"]["sha256"]))
    return on


def _put_back(case: Case, kind: str, cut: int = 0):
    """Adds the blobs of a class that were left out, and takes them from the list."""
    def on(files):
        lines = files.pop(archive.EXCLUDED).splitlines()
        rest = [line for line in lines if json.loads(line)["blob"]["class"] != kind]
        assert len(rest) < len(lines)
        for line in lines:
            if line not in rest:
                name = json.loads(line)["blob"]["sha256"]
                files[archive.blob_path(name)] = case.blobs[name][cut:]
        if rest:
            files[archive.EXCLUDED] = b"".join(line + b"\n" for line in rest)
    return on


def _change_blob(files):
    files[_public(files)[1]] = b"[]"


_files("BLOB-01", _change_blob)
_files("BLOB-02", lambda files: files.pop(_public(files)[1]))
_files("BLOB-03", lambda files: _leave_out(_public(files)[0], "not_selected")(files), right=derived)
_files("BLOB-05", lambda files: files.update({archive.blob_path(jcs.sha256(b"new")): b"new"}))


@case_of("BLOB-04")
def _(profile, folder):
    case = base(profile)
    return [derived(case, _leave_out(case.find("snapshot.extracted")["data"]["text"], "not_redistributable"))]


@case_of("BLOB-06")
def _(profile, folder):
    case = closed(profile)
    return [derived(case, _put_back(case, "source_text"))]


def closed(profile: str) -> Case:
    """A bundle in which one source may not be passed on."""
    if profile == "draft":
        return material.draft(is_open=False)
    case = base(profile)
    case.find("snapshot.stored", source="doi:10.1000/closed")["data"] |= {"redistributable": False, "license": {"spdx": None, "via": "test"}}
    return again(case)


@case_of("BLOB-07")
def _(profile, folder):
    case = base(profile)
    case.find("snapshot.stored", source=DENSE)["data"]["license"]["spdx"] = "CC-BY-NC-4.0"
    return [redone(case)]


@case_of("BLOB-08")
def _(profile, folder):
    case = base(profile)
    return [derived(case, _put_back(case, "chat"))]


@case_of("BLOB-09")
def _(profile, folder):
    case = base(profile)
    case.facts["included"] = {"chat": True}
    name = archive.blob_path(case.find("input.received")["data"]["text"]["sha256"])
    return [manifests(case, lambda files: files.update({name: files[name][16:]}))]


DAMAGE["BLOB-10"] = lambda profile, folder: [closed(profile).pack()]


# ---- the derived files

_files("FILE-01", replaced("data/claims.jsonl", "is better", "is best"))


@case_of("FILE-02")
def _(profile, folder):
    def on(files):
        lines = files["data/checks.jsonl"].splitlines(True)
        lines.remove(next(line for line in lines if b'"fail"' in line))
        files["data/checks.jsonl"] = b"".join(lines)
    return [manifests(base(profile), on)]


_files("FILE-03", lambda files: files.pop("data/checks.jsonl"))


@case_of("FILE-04")
def _(profile, folder):
    case = material.release()
    said = case.files()[archive.HEAD]
    material.end_and_go_on(case)
    case.profile = "draft"
    here = {"seq": case.events[-1]["seq"], "hash": case.events[-1]["hash"]}
    return [manifests(case, lambda files: files.update({archive.HEAD: jcs.encode(json.loads(said) | {"head": here})}))]


@case_of("FILE-05")
def _(profile, folder):
    case = base(profile)
    other = case.copy()
    other.profile = "draft"
    return [manifests(case, lambda files: files.update({archive.HEAD: jcs.encode(other.head())}))]


def _shorter(said):
    entries = [entry for entry in said["guarantees"]["entries"] if entry["id"] != "NC-OPERATOR"]
    said["guarantees"] |= {"entries": entries, "sha256": jcs.digest(entries)}


_files("FILE-06", of_head(_shorter), right=derived)
_files("FILE-07", of_head(lambda said: said["algorithms"].pop(0)))
_files("FILE-08", of_head(lambda said: said.update(sandbox="active")), make=lambda profile: no_sandbox(profile))
_files("FILE-09", lambda files: files.update({archive.CRATE: _other_name(files[archive.CRATE])}))
_files("FILE-10", replaced("data/document/review.tex", "The retriever is better", "The retriever is best"))


def _other_name(data: bytes) -> bytes:
    crate = json.loads(data)
    crate["@graph"][[entry["@id"] for entry in crate["@graph"]].index("./")]["name"] = "Another title"
    return jcs.encode(crate)


def no_sandbox(profile: str) -> Case:
    case = base(profile)
    case.find("session.started")["data"]["sandbox"] = {"active": False, "kind": "none"}
    return Redo(case).run()


# ---- the registries

def looked(profile: str, kind: str) -> tuple:
    """A correct bundle in which the first source or an entry is `absent` or `retracted`, and its two checks."""
    case = base(profile)
    if profile == "check-bib":
        number = {"absent": 2, "retracted": 1, "fine": 0}[kind]
        found = [event for event in checks(case) if event["data"]["target"]["entry"] == number]
    else:
        material.looks(case, DENSE, kind)
        Redo(case).run()
        found = [event for event in checks(case) if event["data"]["target"].get("source") == DENSE]
    return case, {event["data"]["code"]: event for event in found}


def _passes(event: dict, **more) -> None:
    for name in ("reason", "reinstated"):
        event["data"].pop(name, None)
    event["data"] |= {"verdict": "pass", "flags": []} | more


@case_of("REG-01")
def _(profile, folder):
    case, found = looked(profile, "absent")
    assert found["D-ID"]["data"].get("reason") == "identifier_not_found", found["D-ID"]["data"]
    _passes(found["D-ID"], resolved=DENSE)
    return [redone(case, found["D-ID"])]


@case_of("REG-02")
def _(profile, folder):
    case, found = looked(profile, "retracted")
    assert found["D-RETRACT"]["data"]["verdict"] == "fail"
    _passes(found["D-RETRACT"])
    return [redone(case, found["D-RETRACT"])]


def _not_found(event: dict) -> None:
    event["data"].pop("resolved", None)
    event["data"] |= {"verdict": "fail", "reason": "identifier_not_found", "flags": []}


@case_of("REG-03")
def _(profile, folder):
    case, found = looked(profile, "fine")
    event = found["D-ID"]
    event["data"]["responses"] = [*event["data"]["responses"], material.answer(case, Question("csl", "doi.org", ("10.1000/other",)), "<html>no</html>", event["ts"], "not_found")]
    _not_found(event)
    return [redone(case, event)]


@case_of("REG-04")
def _(profile, folder):
    case, found = looked(profile, "fine")
    event = found["D-ID"]
    for response in event["data"]["responses"]:
        fetch = response["fetch"]
        response["fetch"] = {name: fetch[name] for name in ("method", "url", "accept", "at", "redirects", "cached") if name in fetch} | {"outcome": "undetermined", "reason": "timeout"}
    _not_found(event)
    return [redone(case, event)]


@case_of("REG-05")
def _(profile, folder):
    case, found = looked(profile, "fine")
    event = found["D-ID"]
    fetch = next(response["fetch"] for response in event["data"]["responses"] if response["registry"] == "crossref")
    body = case.blobs[fetch["body"]["sha256"]]
    fetch["body"] = case.blob(body.replace(b'"family":"', b'"family":"X', 1))
    return [redone(case, event)]


@case_of("REG-06")
def _(profile, folder):
    case, found = looked(profile, "retracted")
    case.events.remove(found["D-RETRACT"])
    return [redone(case)]


@case_of("REG-07")
def _(profile, folder):
    case = base(profile)
    about = case.find("bibliography.recorded")["data"]
    about["entries"] = case.blob(json.loads(case.blobs[about["entries"]["sha256"]])[:-1])
    case.events = [event for event in case.events if event["type"] != "check.recorded" or event["data"]["target"]["entry"] < about["count"] - 1]
    return [redone(case)]


DAMAGE["REG-08"] = lambda profile, folder: [base(profile).pack()]


@case_of("REG-09")
def _(profile, folder):
    case, found = looked(profile, "fine")
    found["D-ID"]["data"]["algorithm"] = "D-ID@2"
    return [redone(case, found["D-ID"])]


# ---- the claims

def _claimed(name: str, words: str, change, keep_checks: bool = False, make=base):
    """Changes the data of a claim, which then are not made from its line, and computes the rest again."""
    def on(profile, folder):
        case = make(profile)
        claim = of_claim(case, words)
        change(claim["data"])
        return [redone(case, claim, *(checks(case) if keep_checks else ()))]
    DAMAGE[name] = on


def _said(name: str, before: str, after: str, make=base):
    """Changes the line of a claim, and computes everything again except the checks."""
    def on(profile, folder):
        case = make(profile)
        claim = of_claim(case, before)
        claim["data"]["cm"] = claim["data"]["cm"].replace(before, after)
        return [redone(case, *checks(case))]
    DAMAGE[name] = on


def in_milliseconds(profile: str) -> Case:
    case = base(profile)
    retext(case, DENSE, "whatever the length", "in 12 ms, whatever the length")
    of_claim(case, "is better")["data"]["cm"] = "The retriever needs 12 ms [[e:73w4h]]."
    return Redo(case).run()


def retext(case: Case, source: str, before: str, after: str) -> None:
    """Changes the text of a source."""
    snapshot = case.find("snapshot.stored", source=source)["data"]["content"]["sha256"]
    extracted = case.find("snapshot.extracted", snapshot=snapshot)["data"]
    text = case.blobs[extracted["text"]["sha256"]].decode()
    assert before in text
    structure = json.loads(case.blobs[extracted["structure"]["sha256"]])
    for section in structure["sections"]:
        section["end"] += len(after) - len(before)
    extracted["text"] = case.blob(text.replace(before, after), "source_text", sources=extracted["text"]["sources"])
    extracted["structure"] = case.blob(structure, "source_text", sources=extracted["text"]["sources"])


_said("CLAIM-01", "on open data", "on 12 open data")
_said("CLAIM-02", "12 ms", "12 s", make=in_milliseconds)
_claimed("CLAIM-03", "The dense retriever outperforms", lambda about: about["evidence"][0].update(quote=about["evidence"][0]["quote"].replace("strong", "strung")))
_claimed("CLAIM-04", "The dense retriever outperforms", lambda about: about["evidence"][0].update(span={name: at + 1 for name, at in about["evidence"][0]["span"].items()}))
_claimed("CLAIM-11", "is better", lambda about: about["ir"][0].update(s=about["ir"][0]["s"].replace("better", "best")))


def _retold(profile: str) -> Case:
    """The number in the text and in the claim that quotes it, changed together."""
    case = base(profile)
    retext(case, DENSE, "9%-19%", "9%-29%")
    claim = of_claim(case, "9%-19%")
    claim["data"]["cm"] = claim["data"]["cm"].replace("9%-19%", "9%-29%")
    return case


@case_of("CLAIM-05")
def _(profile, folder):
    case = _retold(profile)
    return [redone(case, case.find("fragments.segmented"))]


DAMAGE["CLAIM-06"] = lambda profile, folder: [redone(_retold(profile))]


@case_of("CLAIM-07")
def _(profile, folder):
    case = base(profile)
    event = case.find("fragments.segmented")
    about = event["data"]
    about["fragments"].append(about["fragments"][0] | {"id": ulid(), "exactHash": jcs.sha256(b"Nobody wrote this.")})
    selectors = json.loads(case.blobs[about["selectors"]["sha256"]])
    about["selectors"] = case.blob([*selectors, {"exact": "Nobody wrote this.", "prefix": "", "suffix": ""}], "source_text", sources=about["selectors"]["sources"])
    return [redone(case, event)]


@case_of("CLAIM-08")
def _(profile, folder):
    case = base(profile)
    event = case.find("fragments.segmented")
    about = event["data"]
    text = case.blobs[about["selectors"]["sha256"]].decode()
    about["selectors"] = case.blob(text.replace("strong", "strung"), "source_text", sources=about["selectors"]["sources"])
    return [redone(case, event)]


@case_of("CLAIM-09")
def _(profile, folder):
    case = base(profile)
    claim = of_claim(case, "nothing of its text")["data"]["claim"]
    handle = case.find("handle.issued", handle="e:j3yr8")
    case.events.remove(handle)
    case.events.insert(case.events.index(material.group(case, claim)[-1]) + 1, handle)
    return [redone(case, of_claim(case, "nothing of its text"), *checks(case))]


@case_of("CLAIM-10")
def _(profile, folder):
    case = base(profile)
    claim = of_claim(case, "is better")
    claim["data"]["evidence"][0]["fragment"] = case.find("fragments.segmented", 1)["data"]["fragments"][0]["id"]
    return [redone(case, claim)]


def labelled(case: Case, claim: str, **entry) -> bytes:
    """Writes another label into the last build, and seals."""
    labels = case.find("document.built", -1)["data"]["labels"]
    at = next(at for at, found in enumerate(labels) if found["claim"] == claim)
    labels[at] = {name: labels[at][name] for name in ("claim", "version")} | {"flags": []} | entry
    return sealed(case)


@case_of("CLAIM-12")
def _(profile, folder):
    case = base(profile)
    failed = next(event for event in checks(case) if event["data"]["code"] == "D-NUM" and event["data"]["verdict"] == "fail")
    case.events.remove(failed)
    material.commands(case)
    return [labelled(Redo(case).run(), failed["data"]["target"]["claim"], label="unverified")]


@case_of("CLAIM-13")
def _(profile, folder):
    case = base(profile)
    built = case.find("document.built", -1)
    case.add("glossary.updated", {"added": ["Llama-3"], "removed": ["GPT-4"]}, at=case.events.index(built), doc=None, actor=material.PERSON)
    return [sealed(case)]


@case_of("CLAIM-14")
def _(profile, folder):
    case = closed(profile)
    claim = of_claim(case, "nothing of its text")
    claim["data"]["cm"] = claim["data"]["cm"].replace("nothing of its text may be", "something of its text may be")
    entry = claim["data"]["evidence"][-1]
    entry["anchor"]["exact"] = entry["anchor"]["exact"].replace("nothing", "something")
    if "quote" in entry:
        entry["quote"] = entry["quote"].replace("nothing", "something")
    entry["span"]["end"] += 2
    return [redone(case, claim, *checks(case))]


@case_of("CLAIM-15")
def _(profile, folder):
    case = base(profile)
    case.facts["included"] = {"work": True}
    session, at = case.find("session.started")["session"], case.events.index(case.find("audit.started"))
    origin = {"check": ulid(), "code": "D-ORIGIN", "algorithm": "D-ORIGIN@1", "inputs": [], "verdict": "pass", "flags": []}
    paper = case.blob(b"a paper that the agent wrote")
    work = b"0123456789abcdef" + b"a paper that the agent wrote"
    case.blobs[jcs.sha256(work)] = work
    source = "file:" + paper["sha256"]
    for kind, about in (
        ("workspace.written", {"path": "paper.txt", "before": None, "blob": {"sha256": jcs.sha256(work), "class": "work"}, "by": "ws_write"}),
        ("source.registered", {"source": source, "aliases": [], "csl": case.blob({"type": "article", "title": "A paper"}), "cslOrigin": "user-provided", "via": "library", "responses": []}),
        ("check.recorded", origin | {"target": {"file": paper["sha256"]}}),
    ):
        added = case.add(kind, about, at=at, session=session)
        at += 1
    return [redone(case, added)]


@case_of("CLAIM-16")
def _(profile, folder):
    case = base(profile)
    claim = of_claim(case, "The dense retriever outperforms")
    entry = claim["data"]["evidence"][0]
    whole, last = entry["quote"], entry["anchor"]["end"]
    cut = whole[:whole.index(",") + 1]
    end = " ".join(cut.split()[-4:])
    claim["data"]["cm"] = claim["data"]["cm"].replace(last, end)
    entry["anchor"]["end"], entry["quote"] = end, cut
    entry["span"]["end"] = entry["span"]["start"] + len(cut)
    return [redone(case, claim, *(event for event in checks(case) if event["data"]["target"].get("claim") == claim["data"]["claim"]))]


# ---- the labels

@case_of("LABEL-01")
def _(profile, folder):
    case = base(profile)
    entry = next(entry for entry in case.find("document.built", -1)["data"]["labels"] if entry["label"] in ("unverified", "accepted_unverified"))
    return [labelled(case, entry["claim"], label="verified", by="M")]


@case_of("LABEL-02")
def _(profile, folder):
    case = base(profile)
    claim = of_claim(case, "is better")["data"]["claim"]
    case.events = [event for event in case.events if not (event["type"] == "human.decided" and event["data"].get("claim") == claim)]
    case.events.remove(next(event for event in material.group(case, claim) if event["data"].get("code") == "D-NUM"))
    material.commands(case)
    Redo(case).run()
    assert next(entry for entry in case.find("document.built", -1)["data"]["labels"] if entry["claim"] == claim)["label"] == "pending"
    return [labelled(case, claim, label="unverified")]


def concerned(profile: str) -> Case:
    case = material.draft() if profile == "draft" else material.raw_release()
    if profile == "release":
        case.seal()
    material.looks(case, DENSE, "concern")
    return Redo(case).run() if profile == "draft" else material.finish(case)


@case_of("LABEL-03")
def _(profile, folder):
    case = concerned(profile)
    labels = case.find("document.built", -1)["data"]["labels"]
    next(entry for entry in labels if "concern" in entry["flags"])["flags"].remove("concern")
    return [sealed(case)]


@case_of("LABEL-04")
def _(profile, folder):
    case = base(profile)
    claim = of_claim(case, "worth a try")
    claim["data"]["cm"] = claim["data"]["cm"].replace("c:bs5q7", "c:ac5n4")
    claim["data"]["premises"] = [of_claim(case, "vanishes at scale")["data"]["claim"]]
    if profile == "release":
        case.events = [event for event in case.events if not (event["type"] == "human.decided" and event["data"].get("claim") == claim["data"]["premises"][0])]
    else:
        case.events.remove(case.find("human.decided", claim=claim["data"]["claim"]))
        material.decide(case, "sign", claim["data"]["claim"], at=case.events.index(case.find("document.built")), session=claim["session"])
    return [labelled(Redo(case).run(), claim["data"]["claim"], label="verified", by="H")]


@case_of("LABEL-05")
def _(profile, folder):
    case = base(profile)
    failed = material.judged(case, "fail")[0]
    claim = failed["data"]["target"]["claim"]
    case.events = [event for event in case.events if not (event["type"] == "human.decided" and event["data"].get("claim") == claim)]
    about = {name: value for name, value in failed["data"].items() if name != "reason"} | {"check": ulid(), "verdict": "pass"}
    case.add("check.recorded", about, at=case.events.index(case.find("document.built")), actor=material.AUDITOR, session=failed["session"])
    return [labelled(Redo(case).run(), claim, label="verified", by="M")]


@case_of("LABEL-06")
def _(profile, folder):
    case = base(profile)
    failed = material.judged(case, "fail")[0]
    claim = failed["data"]["target"]["claim"]
    if profile == "draft":
        material.decide(case, "sign", claim, at=case.events.index(case.find("document.built")), session=failed["session"], against=failed["data"]["check"], reason="It does.")
        Redo(case).run()
    signed = case.find("human.decided", claim=claim)
    del signed["data"]["against"], signed["data"]["reason"]
    return [labelled(Redo(case).run(), claim, label="verified", by="H")]


@case_of("LABEL-07")
def _(profile, folder):
    case = base(profile)
    first = of_claim(case, "We think that")
    claim = first["data"]["claim"]
    built = case.events.index(case.find("document.built")) if profile == "draft" else case.events.index(case.find("audit.started"))
    revised = material.revise(case, claim, "We think that this matters, 100% and more.", built)
    decided = material.decide(case, "sign", claim, at=case.events.index(material.last_of(case, revised)) + 1, session=first["session"])
    if profile == "release":
        case.events.remove(next(event for event in case.events if event["type"] == "human.decided" and event["data"].get("claim") == claim and event is not decided))
    Redo(case).run()
    decided["data"]["on"] = first["hash"]
    return [sealed(case)]


@case_of("LABEL-08")
def _(profile, folder):
    case = base(profile)
    case.find("human.decided", decision="accept_unverified")["actor"] = dict(material.AUDITOR)
    return [sealed(case)]


@case_of("LABEL-09")
def _(profile, folder):
    case = base(profile)
    failed = material.judged(case, "fail")[0]
    case.events = [event for event in case.events if not (event["type"] == "human.decided" and event["data"].get("against"))]
    failed["data"] = {name: value for name, value in failed["data"].items() if name != "reason"} | {"verdict": "pass"}
    return [redone(case)]


# ---- the document

def _built(name: str, path: str, change):
    """Changes a file of the last build, as a blob and in the event."""
    def on(profile, folder):
        case = base(profile)
        about = case.find("document.built", -1)["data"]
        file = next(file for file in about["files"] if file["path"] == path)
        text = case.blobs[file["content"]["sha256"]].decode()
        assert change(text) != text
        file["content"] |= {"sha256": case.blob(change(text))["sha256"]}
        return [sealed(case)]
    DAMAGE[name] = on


_built("DOC-01", "review.tex", lambda text: text.replace("\\section{Limits}", "This is certain.\n\n\\section{Limits}"))
_built("DOC-03", "review.tex", lambda text: text.replace("\\keraiamark{unverified}{c:ac5n4}", "").replace("\\keraiamark{accepted-unverified}{c:ac5n4}", ""))
_built("DOC-04", "refs.bib", lambda text: text.replace("Dense", "Sparse", 1))


@case_of("DOC-02")
def _(profile, folder):
    case = base(profile)
    claim = of_claim(case, "is better")["data"]["claim"]
    about = case.find("document.built", -1)["data"]
    ir = json.loads(case.blobs[about["ir"]["sha256"]])

    def without(value):
        if type(value) is list:
            return [without(entry) for entry in value if not (type(entry) is dict and entry.get("claim") == claim)]
        return {name: without(entry) for name, entry in value.items()} if type(value) is dict else value
    assert without(ir) != ir
    about["ir"] = case.blob(without(ir))
    about["labels"] = [entry for entry in about["labels"] if entry["claim"] != claim]
    if profile == "release":
        for kind in ("release.gated", "release.signed"):
            case.find(kind)["data"]["ir"] = about["ir"]["sha256"]
    return [sealed(case)]


@case_of("DOC-05")
def _(profile, folder):
    case = base(profile)
    said = case.head()
    case.events.remove(case.find("document.built"))
    Redo(case).run()
    said["head"] = {"seq": case.events[-1]["seq"], "hash": case.events[-1]["hash"]}
    files = base(profile).files()
    files[archive.LEDGER] = b"".join(jcs.encode(event) + b"\n" for event in case.events)
    files[archive.HEAD] = jcs.encode(said)
    return [pack(tag(files))]


@case_of("DOC-06")
def _(profile, folder):
    case = base(profile)
    built = case.find("document.built")
    material.state(case, "It came later [[e:73w4h]].", "c:44444", 9, at=case.events.index(built) + 1)
    material.commands(case)
    return [redone(case)]


@case_of("DOC-07")
def _(profile, folder):
    case = base(profile)
    reworded(case)
    about = case.find("document.built")["data"]
    about["report"] = case.blob(json.loads(case.blobs[about["report"]["sha256"]]) | {"withdrawn": []})
    return [sealed(case)]


# ---- the release

def _release(name: str):
    """A release in which something else happened; everything that follows is computed again."""
    def keep(change):
        def on(profile, folder):
            case = material.raw_release()
            change(case)
            return [Redo(case).run().pack() if name == "REL-22" else redone(case)]
        DAMAGE[name] = on
        return change
    return keep


def _drop(case: Case, kind: str, **data) -> None:
    case.events.remove(case.find(kind, **data))


def _signed(name: str, change):
    """Changes a finished release, and computes all hashes again."""
    def on(profile, folder):
        case = material.release()
        change(case)
        return [sealed(case)]
    DAMAGE[name] = on


def _undecided(case: Case, claim: str) -> None:
    case.events = [event for event in case.events if not (event["type"] == "human.decided" and event["data"].get("claim") == claim)]


@case_of("REL-01")
def _(profile, folder):
    case = material.release()
    said = case.head()
    case.events.pop()
    said["head"] = {"seq": case.events[-1]["seq"], "hash": case.events[-1]["hash"]}
    files = material.release().files()
    files[archive.LEDGER] = b"".join(jcs.encode(event) + b"\n" for event in case.events)
    files[archive.HEAD] = jcs.encode(said)
    return [pack(tag(files))]


_signed("REL-02", lambda case: case.find("release.signed").update(actor=KERNEL))
_release("REL-03")(lambda case: case.find("release.gated")["data"].update(outcome="blocked", obligations=[{"code": "unsigned_plan"}]))
_release("REL-04")(lambda case: _undecided(case, of_claim(case, "worth a try")["data"]["claim"]))
_release("REL-05")(lambda case: case.find("release.signed").update(ts=later(case.find("release.gated")["ts"], hours=25)))
_release("REL-06")(lambda case: case.find("release.signed").update(ts=later(case.find("release.gated")["ts"], seconds=-1)))


@case_of("REL-07")
def _(profile, folder):
    case = material.raw_release()
    built = case.find("document.built")
    earlier = copy.deepcopy(built) | {"id": ulid(), "hash": fresh()}
    earlier["data"]["build"] = ulid()
    case.events.insert(case.events.index(case.find("release.started")), earlier)
    Redo(case).run()
    case.find("release.signed")["data"]["build"] = earlier["data"]["build"]
    return [sealed(case)]


@_release("REL-08")
def _(case):
    claim = of_claim(case, "We think that")["data"]["claim"]
    revised = material.revise(case, claim, "We think that this matters, 100% and more.", len(case.events) - 1)
    material.decide(case, "sign", claim, at=case.events.index(material.last_of(case, revised)) + 1, session=revised["session"])


_release("REL-09")(lambda case: _drop(case, "human.decided", decision="accept_unverified", claim=of_claim(case, "vanishes at scale")["data"]["claim"]))
_signed("REL-10", lambda case: case.find("release.signed")["data"]["statement"]["signedAgainstAuditor"].pop())
_signed("REL-11", lambda case: case.find("release.signed")["data"]["statement"]["glossaryTerms"].pop())


def _sampled(name: str, change):
    def on(profile, folder):
        case = material.release()
        event = case.find("release.sampled")
        assert len(event["data"]["population"]) == 2 and len(event["data"]["claims"]) == 1
        change(event["data"])
        return [redone(case, event)]
    DAMAGE[name] = on


def _seeded(about):
    about["seed"] = jcs.sha256(b"a seed of my own")
    about["claims"] = statistics.draw(about["seed"], about["population"], 1)


def _smaller(about):
    about["population"].pop()
    about["claims"] = statistics.draw(about["seed"], about["population"], 1)


_sampled("REL-12", lambda about: about.update(claims=[ref for ref in about["population"] if ref not in about["claims"]]))
_sampled("REL-13", _seeded)
_sampled("REL-14", _smaller)


@case_of("REL-15")
def _(profile, folder):
    case = material.release()
    _undecided(case, case.find("release.sampled")["data"]["claims"][0]["claim"])
    return [Redo(case).run().pack()]


@_release("REL-16")
def _(case):
    claim = of_claim(case, "is better")["data"]["claim"]
    audit = next(event["data"]["audit"] for event in case.events if event["type"] == "audit.started" and event["data"]["claims"][0]["claim"] == claim)
    case.events = [event for event in case.events if not (event["type"].startswith(("audit.", "probe.")) and event.get("data", {}).get("audit") == audit)
                   and not (event["type"] == "check.recorded" and event.get("data", {}).get("code") == "M-SUPPORT-AUDIT" and event["data"]["target"]["claim"] == claim)]


def weaken(case: Case, caught: int) -> None:
    """Of the ten probes of every audit, the auditor noticed only some."""
    seen = {}
    for event in case.events:
        if event["type"] == "probe.recorded":
            number = seen[event["data"]["audit"]] = seen.get(event["data"]["audit"], 0) + 1
            event["data"]["verdict"] = "fail" if number <= caught else "pass"


_release("REL-17")(lambda case: weaken(case, 4))


def acknowledge(case: Case, **obligation) -> None:
    release, gate = case.find("release.started")["data"]["release"], case.events.index(case.find("release.gated"))
    case.add("human.decided", {"decision": "acknowledge", "release": release, "obligation": obligation, "reason": "I know."}, at=gate, actor=material.PERSON,
             session=case.find("session.started")["session"])


@_release("REL-18")
def _(case):
    weaken(case, 4)
    total = sum(event["type"] == "probe.recorded" for event in case.events)
    acknowledge(case, code="weak_auditor", probes={"caught": total * 7 // 10, "total": total})


@_release("REL-19")
def _(case):
    case.find("policy.recorded")["data"]["policy"]["support"]["same_family_auditor"] = "forbid"
    for event in case.events:
        if "data" in event and event["actor"].get("role") == "auditor":
            event["actor"] = event["actor"] | {"family": "faux/a"}
        if event["type"] == "audit.started":
            event["data"]["auditor"]["family"] = "faux/a"
    case.find("session.started")["data"]["roles"]["auditor"]["family"] = "faux/a"


@_release("REL-20")
def _(case):
    for event in case.events[case.events.index(case.find("release.started")):]:
        event["ts"] = later(event["ts"], days=2)


_release("REL-21")(lambda case: case.find("session.started")["data"].update(sandbox={"active": False, "kind": "none"}))


@_release("REL-22")
def _(case):
    case.find("policy.recorded")["data"]["policy"]["human"]["sample_size"] = 0
    _drop(case, "release.sampled")


_release("REL-23")(lambda case: _drop(case, "human.decided", decision="sign_plan"))
_release("REL-24")(lambda case: _drop(case, "human.decided", claim=of_claim(case, "We think that")["data"]["claim"]))


_release("REL-27")(lambda case: _drop(case, "human.decided", claim=of_claim(case, "{n ")["data"]["claim"]))


@case_of("REL-25")
def _(profile, folder):
    case = material.release()
    case.events.append(copy.deepcopy(case.events[-1]) | {"id": ulid(), "hash": fresh()})
    return [redone(case)]


DAMAGE["REL-26"] = lambda profile, folder: [concerned(profile).pack()]


# ---- the numbers of the audits

def missed(profile: str) -> Case:
    """A document whose auditor missed one probe of ten."""
    case = base(profile)
    weaken(case, 9)
    return Redo(case).run()


def _audited(name: str, change):
    def on(profile, folder):
        case = missed(profile)
        change(case.find("audit.completed")["data"])
        return [sealed(case)]
    DAMAGE[name] = on


_audited("STAT-01", lambda about: about["probes"].update(caught=about["probes"]["caught"] + 1))
_audited("STAT-03", lambda about: about["probes"].update(low="0.9000"))
_audited("STAT-04", lambda about: about["verdicts"].update(fail=about["verdicts"]["fail"] + 1))


@case_of("STAT-02")
def _(profile, folder):
    case = missed(profile)
    case.events.remove(case.find("probe.recorded", verdict="pass"))
    event = case.find("audit.completed")
    low, high = statistics.interval(9, 9)
    event["data"]["probes"] = {"total": 9, "caught": 9, "low": low, "high": high}
    return [redone(case, event)]


# ---- the report

def _operator(files):
    text = next(entry["text"] for entry in GUARANTEES if entry["id"] == "NC-OPERATOR")
    lines = files[archive.REPORT].decode()
    files[archive.REPORT] = lines.replace(f"<p>NC-OPERATOR: {text.replace('&', '&amp;').replace('<', '&lt;').replace('>', '&gt;')}</p>", "").encode()
    assert "NC-OPERATOR" not in files[archive.REPORT].decode()


def _as_release(files):
    files[archive.REPORT] = report(json.loads(files[archive.HEAD]) | {"profile": "release"}, _title(files))


def _excuse(files):
    files[archive.REPORT] = files[archive.REPORT].replace(b"</body>", b"<p>All is well.</p></body>")
    of_head(lambda said: said.update(report="report@9"))(files)


_files("REP-01", _operator)
_files("REP-02", replaced(archive.REPORT, "</body>", "<script>1</script></body>"))
_files("REP-03", _as_release)
_files("REP-04", _excuse)

_files("VER-01", of_head(lambda said: said.update(format="bundle@1.9")), right=derived)
_files("VER-02", of_head(lambda said: said.update(format="bundle@2.0")), right=derived)
_files("VER-03", of_head(lambda said: said.update(format="bundle@1.0")), right=derived)


# ---- what no verifier can see

DAMAGE["LIMIT-01"] = DAMAGE["LIMIT-05"] = DAMAGE["LIMIT-08"] = lambda profile, folder: [base(profile).pack()]


@case_of("LIMIT-02")
def _(profile, folder):
    case = base(profile)
    failed = material.judged(case, "fail")[0]
    claim = failed["data"]["target"]["claim"]
    audit = next(event["data"]["audit"] for event in case.events if event["type"] == "audit.started" and event["data"]["claims"][0]["claim"] == claim)
    gone = material.group(case, claim)
    case.events = [event for event in case.events if event not in gone and event is not failed and event.get("data", {}).get("audit") != audit]
    return [redone(case)]


@case_of("LIMIT-03")
def _(profile, folder):
    case = base(profile)
    for event in case.events:
        if event.get("actor", {}).get("kind") == "human":
            event["actor"] = {"kind": "human", "username": "zoe"}
    return [redone(case)]


@case_of("LIMIT-04")
def _(profile, folder):
    case = base(profile)
    for event in case.events:
        if "ts" in event:
            event |= _a_year_later({"ts": event["ts"], "data": event["data"]})
    return [redone(case)]


def _a_year_later(value):
    if type(value) is dict:
        return {name: later(entry, days=365) if name in ("ts", "at", "fetchedAt") and type(entry) is str and entry[4:5] == "-" else _a_year_later(entry) for name, entry in value.items()}
    return [_a_year_later(entry) for entry in value] if type(value) is list else value


@case_of("LIMIT-06")
def _(profile, folder):
    case = base(profile)
    retext(case, DENSE, "in every one of the settings", "in none of the settings")
    return [redone(case)]


@case_of("LIMIT-07")
def _(profile, folder):
    case = base(profile)
    material.web(case)
    return [redone(case)]


@case_of("LIMIT-09")
def _(profile, folder):
    case = base(profile)
    of_claim(case, "is better")["data"]["cm"] = "The retriever is worse [[e:73w4h]]."
    return [redone(case)]


@case_of("LIMIT-10")
def _(profile, folder):
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as packed:
        for name, content in base(profile).files().items():
            packed.writestr(f"test/{name}", content)
    return [out.getvalue()]


__all__ = ["DAMAGE"]

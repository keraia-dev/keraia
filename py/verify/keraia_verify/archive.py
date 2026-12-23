# SPDX-License-Identifier: Apache-2.0
"""The archive or the folder, and the names in it (sections 2, 4 and 12).

Nothing is unpacked, nothing is inflated, no link is followed, and no number of the archive decides how much is read.
"""

import hashlib
import os
import re
import stat
import struct
import zlib
from typing import NamedTuple

from . import jcs

MOST_BYTES, MOST_FILES, MOST_NAME = 4_294_967_294, 65_534, 200
LEDGER, HEAD, REPORT, CRATE, EXCLUDED = "data/ledger/events.jsonl", "data/ledger/head.json", "data/report.html", "data/ro-crate-metadata.json", "data/excluded.jsonl"
TAGS = ("bag-info.txt", "bagit.txt", "manifest-sha256.txt", "tagmanifest-sha256.txt")
BLOBS = "data/blobs/sha256/"
REQUIRED = (*TAGS, LEDGER, HEAD, REPORT, CRATE)
KINDS = ("settings", "bibliography", "plans", "sources", "fragments", "claims", "checks", "probes", "decisions", "releases")
MOST_LEDGER, MOST_LINES, MOST_LINE = 1 << 30, 2_000_000, 8 << 20
MOST_JSON, MOST_REPORT = 64 << 20, 256 << 20
_CHUNK = 1 << 20

_TOP = re.compile(r"[a-z0-9][a-z0-9.-]{0,99}")
_NAME = re.compile(rb"(?!\.{1,2}(?:/|\Z))[A-Za-z0-9._-]+(?:/(?!\.{1,2}(?:/|\Z))[A-Za-z0-9._-]+)*")
_BLOB = re.compile(r"data/blobs/sha256/[0-9a-f]{2}/[0-9a-f]{62}")
_DOCUMENT = re.compile(r"data/document/(?:ir\.json|build-report\.json|(?:sections/)?[a-z0-9-]+\.(?:tex|bib|sty))")
_KNOWN = frozenset((*REQUIRED, EXCLUDED, *(f"data/{kind}.jsonl" for kind in KINDS)))

_LOCAL = struct.Struct("<4s5H3I2H")
_CENTRAL = struct.Struct("<4s6H3I5H2I")
_END = struct.Struct("<4s4H2IH")
_DATE = 0x21


class Unreadable(Exception):
    """The file cannot be opened. No verdict."""


class LimitExceeded(Exception):
    """Something is larger than the format allows."""

    def __init__(self, path: str, detail: str):
        super().__init__(f"{path}: {detail}")
        self.path, self.detail = path, detail


class Stop(Exception):
    """The archive cannot be read any further."""


class Entry(NamedTuple):
    size: int
    sha256: str
    place: object  # offset in the archive, or path on the disk


def blob_path(sha256: str) -> str:
    digits = sha256.removeprefix("sha256:")
    return f"{BLOBS}{digits[:2]}/{digits[2:]}"


class Files:
    """The files of a bundle by their names below the top folder."""

    def __init__(self):
        self.entries: dict[str, Entry] = {}
        self.archive = None  # {sha256, bytes} of the archive

    def names(self) -> list:
        return sorted(self.entries)

    def __contains__(self, name: str) -> bool:
        return name in self.entries

    def size(self, name: str) -> int:
        return self.entries[name].size

    def sha256(self, name: str) -> str:
        return self.entries[name].sha256

    def chunks(self, name: str):
        raise NotImplementedError

    def read(self, name: str, most: int = MOST_JSON) -> bytes:
        if self.size(name) > most:
            raise LimitExceeded(name, f"larger than {most} bytes")
        return b"".join(self.chunks(name))

    def lines(self, name: str):
        """The lines with their line feeds. The last one may lack it. A line above the limit ends the reading."""
        rest = b""
        for chunk in self.chunks(name):
            parts = (rest + chunk).split(b"\n")
            rest = parts.pop()
            for part in parts:
                if len(part) >= MOST_LINE:
                    raise LimitExceeded(name, "a line is longer than 8 MiB")
                yield part + b"\n"
            if len(rest) > MOST_LINE:
                raise LimitExceeded(name, "a line is longer than 8 MiB")
        if rest:
            yield rest


class Archive(Files):
    def __init__(self, path: str):
        super().__init__()
        self._file = open(path, "rb")
        self.length = os.fstat(self._file.fileno()).st_size

    def _at(self, offset: int, size: int) -> bytes:
        self._file.seek(offset)
        return self._file.read(size)

    def _pieces(self, offset: int, size: int):
        self._file.seek(offset)
        while size:
            chunk = self._file.read(min(size, _CHUNK))
            if not chunk:
                raise Stop
            size -= len(chunk)
            yield chunk

    def chunks(self, name: str):
        entry = self.entries[name]
        at, end = entry.place, entry.place + entry.size
        while at < end:
            chunk = self._at(at, min(end - at, _CHUNK))
            if not chunk:
                raise Stop
            at += len(chunk)
            yield chunk

    def whole(self) -> dict:
        digest = hashlib.sha256()
        for chunk in self._pieces(0, self.length):
            digest.update(chunk)
        return {"sha256": "sha256:" + digest.hexdigest(), "bytes": self.length}

    def directory(self) -> tuple:
        """The end record, and the entries of the central directory in their order. Raises Stop if there is none."""
        begin = max(0, self.length - _END.size - 0xFFFF)
        tail, at = self._at(begin, self.length - begin), None
        while True:
            at = tail.rfind(b"PK\x05\x06", 0, len(tail) if at is None else at + 3)
            if at < 0:
                raise Stop("no end record")
            if at + _END.size <= len(tail):
                break
        end = _END.unpack_from(tail, at)
        size, offset = end[5], end[6]
        if offset + size > self.length:
            raise Stop("the central directory lies outside of the file")
        entries, place = [], offset
        while place < offset + size:
            data = self._at(place, _CENTRAL.size)
            if len(data) < _CENTRAL.size or data[:4] != b"PK\x01\x02":
                raise Stop("no central directory")
            record = _CENTRAL.unpack(data)
            name = self._at(place + _CENTRAL.size, record[10])
            if record[8] > self.length or record[16] + _LOCAL.size > self.length:
                raise Stop("an entry lies outside of the file")
            entries.append((name, record))
            place += _CENTRAL.size + sum(record[10:13])
            if len(entries) > 0xFFFF:
                raise Stop("too many entries")
        if not entries:
            raise Stop("no central directory")
        return entries, begin + at

    def content_at(self, record) -> int:
        """Where the content of an entry begins: behind its local header."""
        data = self._at(record[16], _LOCAL.size)
        if len(data) < _LOCAL.size:
            raise Stop("an entry lies outside of the file")
        local = _LOCAL.unpack(data)
        begin = record[16] + _LOCAL.size + local[9] + local[10]
        if begin + record[8] > self.length:
            raise Stop("an entry lies outside of the file")
        return begin


class Folder(Files):
    def __init__(self, path: str):
        super().__init__()
        self.root = os.fsencode(path)

    def chunks(self, name: str):
        with os.fdopen(_open(self.entries[name].place), "rb") as file:
            while chunk := file.read(_CHUNK):
                yield chunk


def _open(path: bytes) -> int:
    """Opens a plain file and nothing else, also if somebody exchanges it in this moment."""
    number = os.open(path, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0) | getattr(os, "O_BINARY", 0))
    if not stat.S_ISREG(os.fstat(number).st_mode):
        os.close(number)
        raise OSError("not a plain file")
    return number


def headers(name: bytes, crc: int, size: int, offset: int) -> tuple:
    """The local and the central header that section 2 gives an entry."""
    common = (20, 0, 0, 0, _DATE, crc, size, size, len(name), 0)
    return _LOCAL.pack(b"PK\x03\x04", *common) + name, _CENTRAL.pack(b"PK\x01\x02", 20, *common, 0, 0, 0, 0, offset) + name


def _safe(name: bytes) -> bool:
    return len(name) <= MOST_NAME and _NAME.fullmatch(name) is not None


def _shown(name: bytes) -> str:
    return name.decode("utf-8", "backslashreplace")


def read_archive(path: str, add) -> Archive:
    """Opens an archive and compares it with the one that its entries give. `add(code, path, detail)` takes what is wrong."""
    files = Archive(path)
    files.archive = files.whole()
    if files.length > MOST_BYTES:
        add("limit_exceeded", None, "the archive is larger than the format allows")
    try:
        entries, end = files.directory()
        places = [files.content_at(record) for _, record in entries]
    except Stop as error:
        add("not_an_archive", None, str(error))
        return files
    if len(entries) > MOST_FILES:
        add("limit_exceeded", None, "more files than the format allows")
        return files
    wrong = _compare(files, entries, places, end)
    if wrong is not None:
        add("not_canonical", _shown(wrong) or None, "the archive is not what the format makes of its entries")
    top = entries[0][0].split(b"/", 1)[0]
    if not _TOP.fullmatch(_shown(top)):
        add("unsafe_name", _shown(top), "the name of the top folder")
    names = []
    # In an archive that is not canonical entries may overlap. Their contents are not read, only the version is looked for.
    for (name, record), place in zip(entries, places):
        first, slash, rest = name.partition(b"/")
        if first != top or not slash or not _safe(rest):
            add("unsafe_name", _shown(name), None)
            continue
        names.append(rest.decode("ascii"))
        if record[4] == 0 and names[-1] not in files.entries:
            digest = hashlib.sha256()
            for chunk in files._pieces(place, record[8] if wrong is None else 0):
                digest.update(chunk)
            files.entries[names[-1]] = Entry(record[8], "sha256:" + digest.hexdigest(), place)
    _check_names(names, files, add)
    return files


def _compare(files: Archive, entries: list, places: list, end: int):
    """The name of the first entry where the file differs from the canonical archive, b"" for the rest of it, or None."""
    names = [name for name, _ in entries]
    if names != sorted(names):
        return next(two for one, two in zip(names, names[1:]) if one > two)
    at, central = 0, []
    for (name, record), place in zip(entries, places):
        size, crc = record[8], 0
        if record[9] != size or place != at + _LOCAL.size + len(name):
            return name
        for chunk in files._pieces(place, size):
            crc = zlib.crc32(chunk, crc)
        local, directory = headers(name, crc, size, at)
        if files._at(at, len(local)) != local:
            return name
        central.append(directory)
        at = place + size
    directory = b"".join(central)
    tail = directory + _END.pack(b"PK\x05\x06", 0, 0, len(names), len(names), len(directory), at, 0)
    if at + len(tail) != files.length:
        return b""
    for name, expected in zip(names, central):
        if files._at(at, len(expected)) != expected:
            return name
        at += len(expected)
    return None if at == end and files._at(at, _END.size + 1) == tail[len(directory):] else b""


def read_folder(path: str, add) -> Folder:
    files = Folder(path)
    names, waiting = [], [b""]
    while waiting:
        folder = waiting.pop()
        try:
            found = sorted(os.scandir(os.path.join(files.root, folder)), key=lambda entry: entry.name)
        except OSError as error:
            raise Unreadable(f"{_shown(folder)}: {error.strerror}") from None
        for entry in found:
            name = folder + b"/" + entry.name if folder else entry.name
            if entry.is_symlink() or not (entry.is_dir(follow_symlinks=False) or entry.is_file(follow_symlinks=False)):
                add("special_file", _shown(name), None)
            elif not _safe(name):
                add("unsafe_name", _shown(name), None)
            elif entry.is_dir(follow_symlinks=False):
                waiting.append(name)
            else:
                names.append(name.decode("ascii"))
                if len(names) > MOST_FILES:
                    add("limit_exceeded", None, "more files than the format allows")
                    return files
    for name in names:
        digest, size = hashlib.sha256(), 0
        place = os.path.join(files.root, os.fsencode(name))
        try:
            with os.fdopen(_open(place), "rb") as file:
                while chunk := file.read(_CHUNK):
                    digest.update(chunk)
                    size += len(chunk)
        except OSError as error:
            raise Unreadable(f"{name}: {error.strerror or error}") from None
        files.entries[name] = Entry(size, "sha256:" + digest.hexdigest(), place)
    _check_names(names, files, add)
    return files


def _check_names(names: list, files: Files, add) -> None:
    seen, folders = {}, set()
    for name in names:
        parts = name.lower().split("/")
        folders.update("/".join(parts[:count]) for count in range(1, len(parts)))
    for name in names:
        if name.lower() in seen or name.lower() in folders:
            add("duplicate_name", name, None)
        elif name not in _KNOWN and not _BLOB.fullmatch(name) and not _DOCUMENT.fullmatch(name):
            add("unknown_file", name, None)
        seen[name.lower()] = name
    for name in REQUIRED:
        if name.lower() not in seen:
            add("missing_file", name, None)


def check_limits(files: Files, add) -> None:
    """Sizes, lines and depth, before a parser sees a byte (section 12)."""
    for name in files.names():
        size = files.size(name)
        try:
            if name.endswith(".jsonl"):
                if name == LEDGER and size > MOST_LEDGER:
                    raise LimitExceeded(name, "larger than 1 GiB")
                for number, line in enumerate(files.lines(name), 1):
                    jcs.check_depth(line)
                    if name == LEDGER and number > MOST_LINES:
                        raise LimitExceeded(name, "more than 2,000,000 lines")
            elif name.endswith(".json"):
                jcs.check_depth(files.read(name))
            elif name == REPORT and size > MOST_REPORT:
                raise LimitExceeded(name, "larger than 256 MiB")
        except LimitExceeded as error:
            add("limit_exceeded", error.path, error.detail)
        except jcs.TooDeep:
            add("limit_exceeded", name, "nested deeper than 100")
        except Stop:
            add("not_an_archive", name, "it ends too early")


def open_bundle(path: str, add) -> Files:
    """The files of an archive or a folder. Raises Unreadable if there is nothing to look at."""
    try:
        mode = os.stat(path).st_mode
        if stat.S_ISDIR(mode):
            return read_folder(path, add)
        if not stat.S_ISREG(mode):
            raise Unreadable("neither a file nor a folder")
        return read_archive(path, add)
    except OSError as error:
        raise Unreadable(error.strerror or str(error)) from None


def write_archive(top: str, files: dict) -> bytes:
    """The archive of some files, for tests and for whoever packs a folder again."""
    out, central, at = [], [], 0
    for name in sorted(f"{top}/{name}".encode("ascii") for name in files):
        content = files[name.decode("ascii")[len(top) + 1:]]
        local, directory = headers(name, zlib.crc32(content), len(content), at)
        out += [local, content]
        central.append(directory)
        at += len(local) + len(content)
    directory = b"".join(central)
    return b"".join([*out, directory, _END.pack(b"PK\x05\x06", 0, 0, len(files), len(files), len(directory), at, 0)])

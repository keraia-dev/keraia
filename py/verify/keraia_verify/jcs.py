# SPDX-License-Identifier: Apache-2.0
"""Canonical JSON (section 1) and hashes."""

import hashlib
import json
import re

LARGEST = 2**53 - 1
DEPTH = 100
_STRINGS = re.compile(rb'"(?:[^"\\]|\\.)*"?', re.S)
_NOT_BRACKETS = bytes(byte for byte in range(256) if byte not in b"[]{}")


class NotJson(ValueError):
    """The bytes are no JSON text in UTF-8."""


class NotCanonical(ValueError):
    """The bytes are JSON and not the canonical form of their value."""


class TooDeep(ValueError):
    """Nested deeper than the format allows. Found before a parser sees the bytes."""


def sha256(data: bytes) -> str:
    return "sha256:" + hashlib.sha256(data).hexdigest()


def check_depth(data: bytes) -> None:
    if data.count(b"[") + data.count(b"{") <= DEPTH:
        return
    depth = 0
    for byte in _STRINGS.sub(b"", data).translate(None, _NOT_BRACKETS):
        depth += 1 if byte in b"[{" else -1
        if depth > DEPTH:
            raise TooDeep


def _pairs(pairs):
    found = dict(pairs)
    if len(found) != len(pairs):
        raise NotCanonical("a key stands twice in an object")
    return found


def _integer(text):
    if len(text) > 17 or abs(int(text)) > LARGEST:
        raise NotCanonical("a number is out of range")
    return int(text)


def _fraction(text):
    raise NotCanonical("a number has a fraction or an exponent")


def _constant(text):
    raise NotJson(f"{text} is no JSON")


def _parse(data: bytes, **hooks):
    try:
        text = data.decode("utf-8")
        if text.startswith("\ufeff"):
            raise NotJson("a byte order mark")
        check_depth(data)
        return json.loads(text, parse_constant=_constant, **hooks)
    except (NotCanonical, TooDeep, NotJson):
        raise
    except (ValueError, RecursionError) as error:
        raise NotJson(str(error)) from None


def parse(data: bytes):
    """Any JSON text, for answers of registries and records in CSL-JSON. Fractions become floats, the last of equal keys counts."""
    return _parse(data)


def parse_canonical(data: bytes):
    """The value of a text that is its own canonical form."""
    try:
        value = _parse(data, object_pairs_hook=_pairs, parse_int=_integer, parse_float=_fraction)
    except NotCanonical:
        # It may be no JSON at all behind the place where the reading ended.
        _parse(data)
        raise
    try:
        if encode(value) != data:
            raise NotCanonical("written in another form")
    except UnicodeEncodeError:
        raise NotCanonical("a lone surrogate") from None
    return value


def _sorted(value):
    if isinstance(value, dict):
        return {key: _sorted(value[key]) for key in sorted(value, key=lambda key: key.encode("utf-16-be", "surrogatepass"))}
    if isinstance(value, list):
        return [_sorted(entry) for entry in value]
    return value


def dumps(value) -> str:
    """The canonical form. Keys are sorted by UTF-16 units, which is another order than that of Python only above U+D7FF."""
    text = json.dumps(value, ensure_ascii=False, separators=(",", ":"), sort_keys=True)
    if not text.isascii() and max(text) > "\uD7FF":
        text = json.dumps(_sorted(value), ensure_ascii=False, separators=(",", ":"))
    return text


def encode(value) -> bytes:
    return dumps(value).encode("utf-8")


def digest(value) -> str:
    """"The hash of an object" of the format."""
    return sha256(encode(value))

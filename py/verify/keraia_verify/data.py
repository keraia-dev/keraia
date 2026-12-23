# SPDX-License-Identifier: Apache-2.0
"""The published tables, schemas and lists. In a built `.pyz` they stand next to the code, in the repository where they are published."""

import json
from functools import cache
from pathlib import Path
from importlib.resources import files

FOLDERS = ("conformance/tables", "schema/events", "schema/entities")


def _root():
    packed = files(__package__) / "data"
    if packed.is_dir():
        return packed
    return Path(__file__).resolve().parents[3]


@cache
def raw(name: str) -> bytes:
    return (_root() / name).read_bytes()


@cache
def table(name: str):
    return json.loads(raw(f"conformance/tables/{name}"))


@cache
def schema(kind: str, name: str):
    """The JSON Schema of an event or an entity, or None if this version of the format has none of this name."""
    try:
        return json.loads(raw(f"schema/{kind}/{name}.json"))
    except (FileNotFoundError, KeyError, NotADirectoryError):
        return None


@cache
def event_types() -> frozenset:
    folder = _root() / "schema/events"
    return frozenset(entry.name[:-5] for entry in folder.iterdir() if entry.name.endswith(".json"))


@cache
def constant(path: str):
    """A constant by the name that the annexes use, such as `document.numbers.SIGN`."""
    module, _, name = path.rpartition(".")
    return table("constants.json")[module][name]


@cache
def ranges(text: str) -> tuple:
    """`41-5A 61` as pairs of code points, both ends included."""
    pairs = []
    for part in text.split():
        first, _, last = part.partition("-")
        pairs.append((int(first, 16), int(last or first, 16)))
    return tuple(pairs)

# SPDX-License-Identifier: Apache-2.0
"""JSON Schema as far as the files in `schema/` use it. A keyword that is not known here is an error and no silent pass."""

from functools import cache

from . import data, jcs
from .pattern import pattern

_IGNORED = {"$schema", "$id", "$comment", "description", "x-keraia-private"}
_TYPES = {
    "object": lambda value: type(value) is dict,
    "array": lambda value: type(value) is list,
    "string": lambda value: type(value) is str,
    "integer": lambda value: type(value) is int,
    "number": lambda value: type(value) in (int, float),
    "boolean": lambda value: type(value) is bool,
    "null": lambda value: value is None,
}


def _same(one, other) -> bool:
    return type(one) is type(other) and one == other


def compiled(schema: dict):
    """A function that says whether a value is valid."""
    if schema is True or schema == {}:
        return lambda value: True
    if schema is False:
        return lambda value: False
    known = dict(schema)
    tests = []
    for key in _IGNORED & known.keys():
        known.pop(key)
    kind = known.pop("type", None)
    if "const" in known:
        wanted = known.pop("const")
        tests.append(lambda value: _same(value, wanted))
    elif kind:
        tests.append(_TYPES[kind])
    if "anyOf" in known:
        tests.append(_any_of(known.pop("anyOf")))
    if kind == "object":
        tests.append(_object(known))
    if kind == "array":
        tests.append(_array(known))
    for key, test in (("minimum", lambda value, limit: value >= limit), ("maximum", lambda value, limit: value <= limit),
                      ("minLength", lambda value, limit: len(value) >= limit), ("maxLength", lambda value, limit: len(value) <= limit)):
        if key in known:
            tests.append(lambda value, limit=known.pop(key), test=test: test(value, limit))
    if "pattern" in known:
        found = pattern(known.pop("pattern"), "u")
        tests.append(found.test)
    if known:
        raise ValueError(f"unknown keywords in a schema: {sorted(known)}")
    if len(tests) == 1:
        return tests[0]
    return lambda value: all(test(value) for test in tests)


def _any_of(schemas: list):
    if all(set(entry) <= {"const", "type"} and "const" in entry for entry in schemas):
        texts = {entry["const"] for entry in schemas if type(entry["const"]) is str}
        others = [entry["const"] for entry in schemas if type(entry["const"]) is not str]
        return lambda value: value in texts if type(value) is str else any(_same(value, other) for other in others)
    tests = [compiled(entry) for entry in schemas]
    return lambda value: any(test(value) for test in tests)


def _object(known: dict):
    named = {name: compiled(entry) for name, entry in known.pop("properties", {}).items()}
    required = known.pop("required", [])
    by_pattern = [(pattern(source, "u"), compiled(entry)) for source, entry in known.pop("patternProperties", {}).items()]
    other = compiled(known.pop("additionalProperties", True))

    def test(value: dict) -> bool:
        if any(name not in value for name in required):
            return False
        for name, entry in value.items():
            check = named.get(name)
            if check is None:
                check = next((inner for source, inner in by_pattern if source.test(name)), other)
            if not check(entry):
                return False
        return True
    return test


def _array(known: dict):
    items, least, most = known.pop("items", True), known.pop("minItems", 0), known.pop("maxItems", None)
    unique, further = known.pop("uniqueItems", False), known.pop("additionalItems", True)
    first = [compiled(entry) for entry in items] if isinstance(items, list) else []
    rest = compiled(further if isinstance(items, list) else items)

    def test(value: list) -> bool:
        if len(value) < least or (most is not None and len(value) > most):
            return False
        if not all(check(entry) for check, entry in zip(first, value)) or not all(rest(entry) for entry in value[len(first):]):
            return False
        return not unique or len({jcs.dumps(entry) for entry in value}) == len(value)
    return test


@cache
def validator(kind: str, name: str):
    """The test for `schema/<kind>/<name>.json`, or None if there is no such file."""
    found = data.schema(kind, name)
    return None if found is None else compiled(found)


def valid(kind: str, name: str, value) -> bool:
    test = validator(kind, name)
    return test is not None and test(value)

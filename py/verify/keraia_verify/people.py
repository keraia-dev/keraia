# SPDX-License-Identifier: Apache-2.0
"""Names of persons and lists of authors (B.5)."""

from functools import lru_cache
from typing import NamedTuple

from .biblio import APOSTROPHES, Person, distance, foldr, plain
from .data import constant
from .pattern import listed, named, pattern

_WORD = pattern(r"[\p{L}\p{N}\p{M}]+", "gu")
_CAPITALS = pattern(r"(?<!\p{L})\p{Lu}{2,3}(?!\p{L})", "gu")
_VOWELS = pattern(r"([aou])e|aa", "g")
_SOUNDS = [(pattern(source, "g" if every else ""), by) for source, by, every in (
    (r"c(?![eihkz])|ck|ch(?=[rl])", "k", 1), ("tsch|tch|cz|ch", "c", 1), ("shch|sch|sh|sz", "s", 1), ("zh", "z", 1), ("kh", "h", 1), ("th", "t", 1),
    ("ph", "f", 1), (r"(?<=[eo])ff?$|w", "v", 1), ("x", "ks", 1), ("[ijy]+", "i", 1), ("^ie", "e", 0))]
_DOUBLE = pattern(r"(.)\1", "g")
_NO_NAME = ("for", "the", "collaboration", "team", "group", "consortium")
CLOSENESS = ("same", "variant", "surname", "unknown")


def person(text: str) -> Person:
    """The name of a registry that sends names as one text."""
    parts = [named("registry.names.SUFFIX").replace(part.strip()).strip() for part in plain(text).split(",")]
    parts = [part for part in parts if part]
    if not parts:
        return Person()
    if len(parts) > 1:
        return Person(parts[0], " ".join(parts[1:]))
    initials = named("registry.names.INITIALS_LAST").search(parts[0])
    if initials:
        return Person(initials.group(1), initials.group(2))
    names = parts[0].split(" ")
    at = len(names) - 1
    while at > 1 and names[at - 1] in constant("registry.names.PARTICLES"):
        at -= 1
    return Person(" ".join(names[at:]), " ".join(names[:at]))


@lru_cache(50000)
def _words(text: str, given: bool = False) -> tuple:
    text = APOSTROPHES.replace(text)
    if given:
        text = _CAPITALS.replace(text, lambda found: " " + " ".join(found.group(0)) + " ")
    return tuple(word for found in _WORD.words(text) if (word := foldr(found)))


def last_name(name: Person) -> str | None:
    """The last word of a family name, for a question to a registry."""
    found = _words(name.family)
    return found[-1] if found else None


@lru_cache(50000)
def transcribed(word: str) -> str:
    return _VOWELS.replace(word, lambda found: found.group(1) or "a")


@lru_cache(50000)
def sound(word: str) -> str:
    word = transcribed(word)
    for source, by in _SOUNDS:
        word = source.replace(word, by)
    return _DOUBLE.replace(word, lambda found: found.group(1))


def _is_slip(one: str, two: str) -> bool:
    if abs(len(one) - len(two)) > 1:
        return False
    if distance(one, two) <= 1:
        return True
    at = next(at for at, (x, y) in enumerate(zip(one, two)) if x != y)
    return len(one) == len(two) and one[at:at + 2] == two[at:at + 2][::-1] and one[at + 2:] == two[at + 2:]


class _Reading(NamedTuple):
    given: tuple
    surnames: frozenset
    sound: str
    is_part: bool


def _reading(family: tuple, given: tuple, first=False, is_part=False) -> _Reading:
    particles = constant("registry.names.PARTICLES")
    core = [word for word in family if word not in particles]
    names = ["".join(family), "".join(core)]
    names += [transcribed(name) for name in names]
    if first and len(family) > 1:
        names += [word for word in (family[0], family[-1]) if word not in particles]
    return _Reading(given, frozenset(name for name in names if name), sound(names[1] or names[0]), is_part)


@lru_cache(50000)
def _readings(name: Person) -> tuple:
    family, given = _words(name.family), _words(name.given, True)
    found = [_reading(family, given, first=True)]
    if given:
        found.append(_reading(_words(name.given), _words(name.family, True)))
        found.append(_reading((given[-1], *family), given[:-1]))
    if len(given) > 1:
        found += [_reading((word,), family if at == 0 else given[:at], is_part=True) for at, word in enumerate(given)
                  if len(word) > 2 and word not in constant("registry.names.PARTICLES")]
    return tuple(found)


def _one_given(one: str, two: str) -> str:
    short, long = (one, two) if len(one) <= len(two) else (two, one)
    if one == two or transcribed(one) == transcribed(two) or (long.startswith(short) and (len(short) != 2 or named("registry.names.DIGRAPH").test(short))):
        return "same"
    first, second = sound(short), sound(long)
    if first == second or (len(first) >= 3 and first[0] == second[:1] and _is_slip(first, second)) or (len(short) <= 2 and second.startswith(first)):
        return "variant"
    known = constant("registry.names.SHORT")
    return "variant" if f"{short} {long}" in known or (len(short) == len(long) and f"{long} {short}" in known) else "no"


@lru_cache(50000)
def _given(one: tuple, two: tuple) -> str:
    if not one or not two or "".join(one) == "".join(two):
        return "same"
    found = {_one_given(one[0], other) for other in two} | {_one_given(other, two[0]) for other in one}
    if "same" in found and not all(len(word) > 1 and named("registry.names.PINYIN").test(word) for word in one + two):
        return "same"
    return "variant" if found & {"same", "variant"} else "no"


def group_name(name: Person) -> str:
    text = name.literal if name.literal is not None else f"{name.given} {name.family}"
    return "".join(word for word in _words(text) if word not in _NO_NAME)


def _script(name: Person) -> int | None:
    return next((at for at, script in enumerate(listed("registry.names.SCRIPTS")) if script.test(name.family)), None)


@lru_cache(50000)
def relation(one: Person, two: Person) -> str:
    """`same`, `variant`, `surname`, `unknown` or `no`."""
    if one.literal is not None or two.literal is not None:
        return "same" if group_name(one) and group_name(one) == group_name(two) else "no"
    if _script(one) != _script(two):
        return "unknown"
    names = [(_words(name.family), _words(name.given, True)) for name in (one, two)]
    if sorted(names[0][0] + names[0][1]) == sorted(names[1][0] + names[1][1]):
        return "same"
    ways = [{"".join(given + family), "".join(family + given)} for family, given in names]
    if not (names[0][1] and names[1][1]) and ways[0] & ways[1]:
        return "variant"
    mine, theirs = _readings(one), _readings(two)
    best = "no"
    for left, right in [(mine[0], other) for other in theirs] + [(other, theirs[0]) for other in mine[1:]]:
        agree, given, whole = left.surnames & right.surnames, _given(left.given, right.given), not (left.is_part or right.is_part)
        if agree and given == "same" and whole:
            return "same"
        if given != "no" and (agree or (whole and _is_near(left, right))):
            best = "variant"
    if best == "no" and mine[0].surnames & theirs[0].surnames and _given(mine[0].given, theirs[0].given) == "no":
        return "surname"
    return best


def _is_near(left: _Reading, right: _Reading) -> bool:
    one, two = left.sound, right.sound
    if min(len(one), len(two)) < 3 or abs(len(one) - len(two)) > 1:
        return False
    initials = [reading.given[0][0] if reading.given else None for reading in (left, right)]
    return one == two or (min(len(one), len(two)) >= 5 and initials[0] == initials[1] and _is_slip(one, two))


class Authors(NamedTuple):
    status: str
    extra: tuple = ()
    omitted: tuple = ()
    renamed: tuple = ()
    reordered: bool = False

    @property
    def rank(self) -> int:
        return constant("registry.identity.AUTHOR_RANK")[self.status]

    @property
    def agree(self) -> bool:
        return self.status in ("same", "incomplete")

    @property
    def merely_reordered(self) -> bool:
        return self.reordered and not self.extra and not self.omitted


def authors(claimed, truncated: bool, registered, complete: bool | None) -> Authors:
    if not claimed or not registered:
        return Authors("unknown")
    literals = {group_name(name) for name in (*claimed, *registered) if name.literal is not None}

    def is_group(name: Person) -> bool:
        return name.literal is not None or named("registry.names.COLLECTIVE").test(name.family) or group_name(name) in literals
    groups = [[name for name in side if is_group(name)] for side in (claimed, registered)]
    all_groups = [len(groups[0]) == len(claimed), len(groups[1]) == len(registered)]
    if any(all_groups):
        if {group_name(name) for name in groups[0]} & {group_name(name) for name in groups[1]}:
            return Authors("same" if all_groups[0] else "incomplete")
        if all(all_groups):
            return Authors("different", tuple(claimed), tuple(registered))
    mine, theirs = ([name for name in side if not is_group(name)] for side in (claimed, registered))
    if not mine or not theirs:
        return Authors("unknown")
    return _matched(mine, truncated, theirs, complete)


def _matched(mine: list, truncated: bool, theirs: list, complete: bool | None) -> Authors:
    free, pairs, extra, foreign, last = set(range(len(theirs))), [], [], False, -1
    for at, name in enumerate(mine):
        best, place = None, None
        for to in ([last + 1] if last + 1 in free else []) + sorted(free - {last + 1}):
            found = relation(name, theirs[to])
            if found == "no" or (found == "unknown" and to != at):
                continue
            if best is None or CLOSENESS.index(found) < CLOSENESS.index(best):
                best, place = found, to
            if found == "same":
                break
        if best is None:
            extra.append(name)
            foreign = foreign or not (complete is False and at >= len(theirs))
            if len(extra) > 50 and not pairs:
                break
            continue
        free.discard(place)
        last = place
        pairs.append((name, place, best))
    omitted = tuple(theirs[to] for to in sorted(free))
    renamed = tuple((name, theirs[to]) for name, to, found in pairs if found != "same")
    places = [to for _, to, _ in pairs]
    reordered = places != sorted(places)

    def result(status: str) -> Authors:
        return Authors(status, tuple(extra), omitted, renamed, reordered)
    if not pairs:
        return result("different")
    if all(found == "unknown" for _, _, found in pairs):
        return result("unknown")
    if reordered or places[0] != 0 or (not extra and 2 * sum(found == "surname" for _, _, found in pairs) > len(mine)):
        return result("mismatch")
    if extra:
        return result("incomplete" if not foreign else "unconfirmed" if complete is None else "mismatch")
    return result("same" if not omitted or (truncated and places == list(range(len(places)))) else "incomplete")

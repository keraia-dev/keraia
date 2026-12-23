# SPDX-License-Identifier: Apache-2.0
"""Regular expressions of ECMAScript 2024 with the engine of Python.

The annexes state patterns in the language of ECMAScript. This module parses one and writes it as a pattern for `re` that
matches the same texts: classes are written out as ranges, `i` is resolved by hand, `\\d`, `\\w`, `\\s` and `$` get the
meaning they have there, and a lookbehind of any length becomes one lookbehind for each length.
"""

import re
from bisect import bisect_right
from functools import cache

from .data import constant
from .uni import of_class

TOP = 0x10FFFF
SPACE = ((9, 13), (0x20, 0x20), (0xA0, 0xA0), (0x1680, 0x1680), (0x2000, 0x200A), (0x2028, 0x2029), (0x202F, 0x202F), (0x205F, 0x205F), (0x3000, 0x3000), (0xFEFF, 0xFEFF))
DIGIT = ((0x30, 0x39),)
WORD = ((0x30, 0x39), (0x41, 0x5A), (0x5F, 0x5F), (0x61, 0x7A))
LINE_ENDS = ((10, 10), (13, 13), (0x2028, 0x2029))
CONTROL = {"t": 9, "n": 10, "v": 11, "f": 12, "r": 13, "0": 0}
FOREVER = -1
# Most texts have only these characters. A pattern in which every class is cut down to them matches the same and is compiled much faster.
NEAR = ((0, 0xFF), (0x2010, 0x2026), (0xFFFC, 0xFFFC))
_FAR = re.compile("[^\\x00-\\xff\\u2010-\\u2026\\ufffc]")


def merged(pairs) -> tuple:
    return pairs if len(pairs) < 2 and type(pairs) is tuple else _merged(tuple(pairs))


@cache
def _merged(pairs: tuple) -> tuple:
    out = []
    for first, last in sorted(pairs):
        if out and first <= out[-1][1] + 1:
            out[-1][1] = max(out[-1][1], last)
        else:
            out.append([first, last])
    return tuple((first, last) for first, last in out)


@cache
def complement(pairs: tuple) -> tuple:
    out, at = [], 0
    for first, last in merged(pairs):
        if first > at:
            out.append((at, first - 1))
        at = last + 1
    if at <= TOP:
        out.append((at, TOP))
    return tuple(out)


def without(pairs, taken) -> tuple:
    return complement(merged(complement(merged(pairs)) + merged(taken)))


@cache
def _orbits(unicode: bool) -> dict:
    """Code points that `i` treats as equal: by simple case folding with `u`, by the upper case of one unit without."""
    groups = {}
    for point in range(0x1FFFF if unicode else 0xFFFF):
        char = chr(point)
        if unicode:
            folded = char.casefold()
            if len(folded) != 1:
                folded = char.lower()
            key = folded if len(folded) == 1 else char
        else:
            key = char.upper()
            if len(key) != 1 or (point >= 128 and ord(key) < 128):
                key = char
        if key != char:
            groups.setdefault(ord(key), {ord(key)}).add(point)
    return {point: group for group in groups.values() for point in group}


@cache
def any_case(pairs: tuple, unicode: bool) -> tuple:
    """The class with every code point that `i` makes equal to one of its own."""
    found, starts = [], [first for first, _ in pairs]
    for point, group in _orbits(unicode).items():
        at = bisect_right(starts, point) - 1
        if at >= 0 and point <= pairs[at][1]:
            found.extend((other, other) for other in group)
    return merged(pairs + tuple(found))


# Nodes: ("set", ranges) ("seq", nodes) ("alt", nodes) ("group", number, name, node) ("look", ahead, negative, node)
# ("repeat", node, least, most, lazy) ("back", number) ("start",) ("end",) ("edge", negative)

class _Parser:
    def __init__(self, source: str, flags: str):
        self.text, self.at = source, 0
        self.unicode, self.sets, self.fold = "u" in flags or "v" in flags, "v" in flags, "i" in flags
        self.groups, self.names = 0, {}

    def error(self):
        raise ValueError(f"cannot read the pattern at {self.at}: {self.text}")

    def peek(self, text: str) -> bool:
        return self.text.startswith(text, self.at)

    def take(self, text: str) -> bool:
        if self.peek(text):
            self.at += len(text)
            return True
        return False

    def set(self, pairs, negative=False):
        pairs = merged(pairs)
        if self.fold:
            pairs = any_case(pairs, self.unicode)
        return ("set", complement(pairs) if negative else pairs)

    def alternatives(self):
        found = [self.sequence()]
        while self.take("|"):
            found.append(self.sequence())
        return found[0] if len(found) == 1 else ("alt", found)

    def sequence(self):
        nodes = []
        while self.at < len(self.text) and self.text[self.at] not in "|)":
            nodes.append(self.quantified(self.atom()))
        return nodes[0] if len(nodes) == 1 else ("seq", nodes)

    def quantified(self, node):
        found = re.compile(r"([*+?]|\{(\d+)(,?)(\d*)\})(\??)").match(self.text, self.at)
        if not found:
            return node
        self.at = found.end()
        kind = found[1]
        if kind in "*+?":
            least, most = {"*": (0, FOREVER), "+": (1, FOREVER), "?": (0, 1)}[kind]
        else:
            least = int(found[2])
            most = (int(found[4]) if found[4] else FOREVER) if found[3] else least
        return ("repeat", node, least, most, bool(found[5]))

    def atom(self):
        if self.take("("):
            return self.group()
        if self.take("["):
            return ("set", self.brackets())
        if self.take("^"):
            return ("start",)
        if self.take("$"):
            return ("end",)
        if self.take("."):
            return ("set", complement(LINE_ENDS))
        if self.take("\\"):
            return self.escape()
        char = self.text[self.at]
        self.at += 1
        if not self.unicode and ord(char) > 0xFFFF:
            self.error()
        return self.set(((ord(char), ord(char)),))

    def group(self):
        for start, ahead, negative in (("?=", True, False), ("?!", True, True), ("?<=", False, False), ("?<!", False, True)):
            if self.take(start):
                node = self.alternatives()
                self.close()
                return ("look", ahead, negative, node)
        if self.take("?:"):
            node = self.alternatives()
            self.close()
            return node if node[0] != "alt" else ("seq", [node])
        self.groups += 1
        number, name = self.groups, None
        found = re.compile(r"\?<([A-Za-z]\w*)>").match(self.text, self.at)
        if found:
            self.at, name = found.end(), found[1]
            self.names[name] = number
        node = self.alternatives()
        self.close()
        return ("group", number, name, node)

    def close(self):
        if not self.take(")"):
            self.error()

    def escape(self):
        char = self.text[self.at]
        if char in "bB":
            self.at += 1
            return ("edge", char == "B")
        if char in "123456789":
            self.at += 1
            return ("back", int(char))
        if char == "k":
            found = re.compile(r"k<(\w+)>").match(self.text, self.at)
            self.at = found.end()
            return ("back", self.names[found[1]])
        pairs, negative = self.escaped()
        return self.set(pairs, negative)

    def escaped(self) -> tuple:
        """What stands behind a backslash, in a class or outside of one: ranges, and whether they are excluded."""
        char = self.text[self.at]
        self.at += 1
        if char in "dDwWsS":
            return {"d": DIGIT, "w": WORD, "s": SPACE}[char.lower()], char.isupper()
        if char in "pP":
            found = re.compile(r"\{([^}]+)\}").match(self.text, self.at)
            self.at = found.end()
            return of_class(found[1]), char == "P"
        if char == "u":
            found = re.compile(r"\{([0-9A-Fa-f]+)\}|([0-9A-Fa-f]{4})").match(self.text, self.at)
            self.at = found.end()
            point = int(found[1] or found[2], 16)
        elif char == "x":
            point = int(self.text[self.at:self.at + 2], 16)
            self.at += 2
        elif char in CONTROL:
            point = CONTROL[char]
        elif char.isalnum():
            self.error()
        else:
            point = ord(char)
        return ((point, point),), False

    def brackets(self) -> tuple:
        negative = self.take("^")
        pairs = []
        while not self.take("]"):
            if self.sets and self.take("--"):
                pairs = list(without(pairs, self.operand()))
            else:
                pairs.extend(self.member())
        found = merged(pairs)
        if self.fold:
            found = any_case(found, self.unicode)
        return complement(found) if negative else found

    def operand(self) -> tuple:
        if self.take("["):
            return self.brackets()
        return self.single()

    def member(self) -> tuple:
        if self.sets and self.peek("["):
            return self.operand()
        first = self.single()
        if self.peek("-") and not self.peek("-]") and not (self.sets and self.peek("--")) and len(first) == 1 and first[0][0] == first[0][1]:
            before = self.at
            self.at += 1
            last = self.single()
            if len(last) == 1 and last[0][0] == last[0][1]:
                return ((first[0][0], last[0][0]),)
            self.at = before
        return first

    def single(self) -> tuple:
        if self.take("\\"):
            if self.take("b"):
                return ((8, 8),)
            pairs, negative = self.escaped()
            return complement(pairs) if negative else pairs
        char = self.text[self.at]
        self.at += 1
        return ((ord(char), ord(char)),)


def _write_set(pairs, near=False) -> str:
    if near and pairs != ((0, TOP),):
        pairs = without(NEAR, complement(pairs))
    if not pairs:
        return "(?!)"

    def one(point: int) -> str:
        char = chr(point)
        return char if char.isascii() and char.isalnum() else f"\\u{point:04x}" if point <= 0xFFFF else f"\\U{point:08x}"
    if len(pairs) == 1 and pairs[0] == (0, TOP):
        return "(?s:.)"
    if len(pairs) == 1 and pairs[0][0] == pairs[0][1]:
        return one(pairs[0][0])
    return "[" + "".join(one(first) if first == last else one(first) + "-" + one(last) for first, last in pairs) + "]"


def _variants(node, bound: int, near: bool) -> list:
    """The node as alternatives that each have one length: [(length, pattern)]."""
    kind = node[0]
    if kind == "set":
        return [(1, _write_set(node[1], near))]
    if kind == "seq":
        found = [(0, "")]
        for part in node[1]:
            found = [(size + more, text + added) for size, text in found for more, added in _variants(part, bound, near)]
        return found
    if kind == "alt":
        return [variant for part in node[1] for variant in _variants(part, bound, near)]
    if kind == "repeat":
        inner = _variants(node[1], bound, near)
        if len(inner) != 1:
            raise ValueError("a repetition of alternatives in a lookbehind")
        size, text = inner[0]
        most = bound if node[3] == FOREVER else node[3]
        return [(size * times, f"(?:{text}){{{times}}}" if times else "") for times in range(node[2], max(most, node[2]) + 1)]
    if kind in ("start", "edge"):
        return [(0, _write(node, bound, near))]
    if kind == "look":
        return [(0, _write(node, bound, near))]
    raise ValueError(f"{kind} in a lookbehind")


def _behind(node, negative: bool, bound: int, near: bool) -> str:
    by_size = {}
    for size, text in _variants(node, bound, near):
        by_size.setdefault(size, []).append(text)
    sign = "(?<!" if negative else "(?<="
    parts = [sign + "|".join(texts) + ")" for texts in by_size.values()]
    if negative:
        return "".join(parts)
    return parts[0] if len(parts) == 1 else "(?:" + "|".join(parts) + ")"


def _write(node, bound: int, near: bool) -> str:
    kind = node[0]
    if kind == "set":
        return _write_set(node[1], near)
    if kind == "seq":
        return "".join(f"(?:{_write(part, bound, near)})" if part[0] == "alt" else _write(part, bound, near) for part in node[1])
    if kind == "alt":
        return "|".join(_write(part, bound, near) for part in node[1])
    if kind == "group":
        name = f"?P<{node[2]}>" if node[2] else ""
        return f"({name}{_write(node[3], bound, near)})"
    if kind == "repeat":
        most = "" if node[3] == FOREVER else node[3]
        inner = _write(node[1], bound, near)
        return f"(?:{inner}){{{node[2]},{most}}}" + ("?" if node[4] else "")
    if kind == "look":
        if node[1]:
            return ("(?!" if node[2] else "(?=") + _write(node[3], bound, near) + ")"
        return _behind(node[3], node[2], bound, near)
    if kind == "back":
        return f"(?:\\{node[1]})"
    if kind == "start":
        return "\\A"
    if kind == "end":
        return "\\Z"
    return "\\B" if node[1] else "\\b"


def _open_repeats(node, behind=False) -> list:
    """The sets that a lookbehind of the pattern repeats without an end."""
    if node[0] == "look":
        return _open_repeats(node[3], behind or not node[1])
    if node[0] == "group":
        return _open_repeats(node[3], behind)
    if node[0] == "repeat":
        inner = _open_repeats(node[1], behind)
        return inner + [node[1][1]] if behind and node[3] == FOREVER else inner
    if node[0] in ("seq", "alt"):
        return [found for part in node[1] for found in _open_repeats(part, behind)]
    return []


def _units(text: str) -> str:
    """The UTF-16 units of a text, one code point each."""
    data = text.encode("utf-16-le", "surrogatepass")
    return "".join(chr(data[at] | data[at + 1] << 8) for at in range(0, len(data), 2))


def _joined(units: str) -> str:
    return units.encode("utf-16-le", "surrogatepass").decode("utf-16-le", "surrogatepass")


class _UnitMatch:
    """A match in UTF-16 units, seen in code points."""

    def __init__(self, found, places):
        self._found, self._places, self.re = found, places, found.re

    def start(self, group=0):
        at = self._found.start(group)
        return at if at < 0 else self._places[at]

    def end(self, group=0):
        at = self._found.end(group)
        return at if at < 0 else self._places[at]

    def group(self, group=0):
        text = self._found.group(group)
        return text if text is None else _joined(text)

    __getitem__ = group


class Pattern:
    def __init__(self, source: str, flags: str = ""):
        self.source, self.flags = source, flags
        parser = _Parser(source, flags)
        if "m" in flags or "s" in flags:
            raise ValueError("the flags m and s are not used by the format")
        self._node = parser.alternatives()
        if parser.at != len(source):
            parser.error()
        self._by_units = not parser.unicode
        self._open = [re.compile(_write_set(pairs) + "+") for pairs in _open_repeats(self._node)]
        self._compiled = {}

    def _for(self, text: str):
        bound = 0
        if self._open:
            longest = max((len(run) for pattern in self._open for run in pattern.findall(text)), default=0)
            bound = 1 << longest.bit_length()
        key = bound, not _FAR.search(text)
        if key not in self._compiled:
            self._compiled[key] = re.compile(_write(self._node, *key), re.ASCII)
        return self._compiled[key]

    def _places(self, text: str):
        if not self._by_units or text.isascii() or max(text, default="") <= "\uFFFF":
            return None
        places = []
        for at, char in enumerate(text):
            places.extend((at, at) if char > "\uFFFF" else (at,))
        return places + [len(text)]

    def _run(self, name: str, text: str, at: int):
        places = self._places(text)
        if places is None:
            return getattr(self._for(text), name)(text, at)
        text = _units(text)
        found = getattr(self._for(text), name)(text, places.index(at))
        return found and _UnitMatch(found, places)

    def of(self, text: str):
        """The compiled pattern for many places of one text. Only for patterns with the flag `u`, which count code points."""
        if self._by_units:
            raise ValueError("needs the flag u")
        return self._for(text)

    def at(self, text: str, at: int):
        """A match that begins exactly here: the flag `y`."""
        return self._run("match", text, at)

    def search(self, text: str, at: int = 0):
        return self._run("search", text, at)

    def test(self, text: str) -> bool:
        return self.search(text) is not None

    def all(self, text: str) -> list:
        places = self._places(text)
        if places is None:
            return list(self._for(text).finditer(text))
        text = _units(text)
        return [_UnitMatch(found, places) for found in self._for(text).finditer(text)]

    def words(self, text: str) -> list:
        return [found.group(0) for found in self.all(text)]

    def replace(self, text: str, by="") -> str:
        """`by` is a text that is taken as it is, or a function of the match. Without the flag `g` only the first match counts."""
        units = self._places(text) is not None
        if units:
            text = _units(text)
        out = self._for(text).sub(by if callable(by) else lambda _: by, text, count=0 if "g" in self.flags else 1)
        return _joined(out) if units else out

    def split(self, text: str) -> list:
        """The parts between the matches, without groups. An empty match divides nowhere at the ends."""
        parts, begin = [], 0
        for found in self.all(text):
            if found.end() == found.start() and found.start() in (0, len(text)):
                continue
            parts.append(text[begin:found.start()])
            begin = found.end()
        return parts + [text[begin:]]


@cache
def pattern(source: str, flags: str = "") -> Pattern:
    return Pattern(source, flags)


@cache
def named(path: str) -> Pattern:
    """A pattern of `tables/constants.json`, such as `document.numbers.SIGN`."""
    value = constant(path)
    return pattern(value["pattern"], value["flags"])


@cache
def listed(path: str) -> tuple:
    return tuple(pattern(value["pattern"], value["flags"]) for value in constant(path))

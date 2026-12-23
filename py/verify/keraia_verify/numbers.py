# SPDX-License-Identifier: Apache-2.0
"""Numbers and units in a text (Annex A.4)."""

import re
from fractions import Fraction
from functools import cache, lru_cache
from typing import NamedTuple

from .data import constant
from .pattern import named, pattern
from .uni import SPACES, fold, is_class, nfkd

_PLAIN = re.compile(r"[0-9]+")
_DECIMAL = re.compile(r"(\d{1,3}(?:,\d{3})+|\d+)?(?:\.(\d+))?([HKMBT])?(?:e(-?\d{1,3}))?", re.ASCII)
_PART = re.compile(r"(?:(\d+) )?(\d+)/(\d+)(?: ([a-z]+))?", re.ASCII)
_ROMAN = re.compile(r"(?:[IVX]{2,}|(?=.*X)[IVXLC]{3,}|[A-Z]{4,})")
_SHARED = pattern(r"[^\s([{]+(?=\s?$)", "u")
_ARTICLE = pattern(r"(?<!\p{L})an?\s$", "iu")
_DEVIATION = pattern(r"^\s?±\s?$", "u")
_NAMED = pattern(r"\p{Lu}[\p{L}\p{N}]*\s$", "u")
_POWERS = {"H": 2, "K": 3, "M": 6, "B": 9, "T": 12}
_FILLERS = frozenset("mere full good whole further bare solid".split())
_NO_SHARE = frozenset("in of as the per and or".split())


class Token(NamedTuple):
    text: str
    unit: str | None
    start: int
    end: int
    begin: int  # `from` of the format
    to: int


class Row(NamedTuple):
    text: str
    start: int
    end: int
    begin: int
    to: int


class Phrase(NamedTuple):
    words: list
    value: Fraction
    end: int
    unit: str | None = None
    share: bool = False  # the denominator is above 1 before the value is reduced


@cache
def _numbers(name: str) -> dict:
    """A list of words with their values."""
    return {word: int(value) for word, value in constant(f"document.numbers.{name}").items()}


@cache
def _units() -> tuple:
    symbols, words = {}, {}
    for line in constant("document.units.DICTIONARY").split("\n"):
        if not line.strip():
            continue
        unit, _, rest = line.partition(":")
        left, _, right = rest.partition("|")
        symbols.update((entry.strip(), unit) for entry in left.split(",") if entry.strip())
        words.update((entry.strip(), unit) for entry in right.split(",") if entry.strip())
    return symbols, words


def _is_space(char: str) -> bool:
    return char in SPACES and char != "\x85"


class _Reader:
    """One folded text, in which a phrase or a token is looked for at a place."""

    def __init__(self, text: str):
        self.text, self.last = text, 0
        self._patterns = {}

    def match(self, name: str, at: int):
        found = self._patterns.get(name)
        if found is None:
            found = self._patterns[name] = named(f"document.{name}").of(self.text).match
        return found(self.text, at)

    def char(self, at: int) -> str:
        return self.text[at] if 0 <= at < len(self.text) else ""

    def wordlike(self, at: int) -> bool:
        char = self.char(at)
        return bool(char) and (is_class(char, "L") or is_class(char, "N"))

    # ---- units

    def single_unit(self, at: int):
        symbol, word = self.match("units.SYMBOL", at), self.match("units.WORD", at)
        symbols, words = _units()
        if symbol and (not word or symbol.end() >= word.end()):
            unit, end = symbols[symbol[1]], symbol.end()
        elif word:
            unit, end = words[re.sub(r"[^a-z]", " ", word[1].lower())], word.end()
        else:
            return None
        if unit != "%":
            power = self.match("units.POWER", end)
            if power:
                digits = power[1] or ("-" if power[2] else "") + str("¹²³".index(power[3]) + 1)
                unit, end = f"{unit}^{digits}", power.end()
        return unit, end

    def unit(self, at: int):
        """The unit behind a number and its end, or None."""
        if self.match("units.TIMES", at):
            return "x", at + 1
        behind = self.match("units.LEAD", at).end()
        found = self.single_unit(behind)
        if not found and self.char(at) == "-":
            found = self.single_unit(at + 1)
        if not found:
            adjective = self.match("units.ADJECTIVE", behind)
            found = adjective and self.single_unit(adjective.end())
        if not found:
            return None
        unit, end = found
        while self.char(end) == "/":
            below = self.single_unit(end + 1)
            if not below:
                word = self.match("units.DENOMINATOR", end + 1)
                if not word:
                    break
                below = word[0], word.end()
            unit, end = f"{unit}/{below[0]}", below[1]
        return unit, end

    def finish(self, form: str, start: int, end: int, digits: int, implied=None) -> Token:
        begin, unit = start, None
        currency = named("document.units.CURRENCY_BEFORE").search(self.text[max(0, digits - 4):digits])
        if currency:
            unit = _units()[0][currency[0].strip()]
            begin = min(start, digits - len(currency[0]))
        sign = named("document.numbers.COMPARATOR").search(self.text[max(0, begin - 2):begin])
        if sign:
            begin -= len(sign[0])
        behind = self.unit(end)
        to = behind[1] if behind else end
        more = behind and self.match("numbers.AND_A_PART", to)
        if more:
            part, to = more[1].lower(), more.end()
            form += f" and a {part}" if _lettered(form) else f" 1/{_numbers('PARTS')[part]}"
        return Token(form, unit or implied or (behind and behind[0]), start, end, begin, to)

    def whole(self, end: int) -> tuple:
        """What a share that ends here is a share of: the word that multiplies it, if there is one, and where the number ends."""
        found = self.match("numbers.WHOLE", end)
        if found:
            return found[1].lower(), found.end()
        found = self.match("numbers.ONE", end)
        return "", found.end() if found and self.unit(found.end()) else end

    def fraction(self, form: str, start: int, end: int, digits: int) -> Token:
        word, end = self.whole(end)
        return self.finish(f"{form} {word}" if word else form, start, end, digits)

    # ---- numerals

    def script(self, text: str) -> str:
        """`½` as `1/2`, raised digits as `^2`, lowered ones as `_2`."""
        plain = nfkd(text.strip("".join(SPACES))).replace("\u2044", "/")
        if "/" in plain:
            return plain
        mark = "_" if text[-1] in "₀₁₂₃₄₅₆₇₈₉" else "^"
        minus = "-" if text[0] in "⁻₋" else ""
        return mark + minus + "".join(char for char in plain if char.isascii() and char.isdigit())

    def exponent(self, groups) -> str:
        sign = digits = ""
        for one, two in zip(groups[::2], groups[1::2]):
            if two is not None:
                sign, digits = one, nfkd(two)
        return ("-" if sign in ("-", "⁻") else "") + (digits.lstrip("0") or "0")

    def numeral(self, at: int):
        found = self.match("numbers.DISGUISED", at)
        if found:
            return self.finish(found[0], at, found.end(), at)
        found = self.match("numbers.SCRIPT", at)
        if found:
            return self.finish(self.script(found[0]), at, found.end(), at)
        found = self.match("numbers.VULGAR", at)
        if found:
            return self.fraction(self.script(found[0]), at, found.end(), at)
        digits, sign = at, ""
        if self.match("numbers.SIGN", at):
            between = self.text[self.last:at]
            if not (_is_space(self.char(at + 1) or "x") and self.last > 0 and all(char in SPACES for char in between)):
                sign, digits = self.text[at], at + 1
                currency = self.match("numbers.CURRENCY", digits)
                if currency:
                    digits = currency.end()
                if self.char(digits) and _is_space(self.char(digits)):
                    digits += 1
        found = self.match("numbers.UNCLEAR", digits)
        if found:
            form = found[0]
        else:
            found = self.match("numbers.CORE", digits)
            if not found:
                return None
            form = "".join(char for char in found[0] if char not in SPACES)
        end = found.end()
        decade = re.fullmatch(r"[0-9]{3}0", form) or (re.fullmatch(r"[0-9]0", form) and named("document.numbers.DECADE").search(self.text[max(0, at - 7):at]))
        if decade and self.char(end) == "s" and not is_class(self.char(end + 1) or " ", "L"):
            return self.finish(form + "s", at, end + 1, digits)._replace(unit=None, to=end + 1)
        shared = self.shared(form, end, at) if _PLAIN.fullmatch(form) else None
        if shared:
            return self.fraction(("-" if sign and sign != "+" else "") + shared[0], at, shared[1], digits)
        form, end = self.power(form, end)
        scale = self.match("numbers.SCALE", end)
        if scale and scale[1] not in ("m", "b", "t"):
            form += constant("document.numbers.SCALES")[(scale[1] or scale[2]).lower()]
            end = scale.end()
        if _PLAIN.fullmatch(form) and not self.unit(end):
            suffix = self.match("numbers.SUFFIX", end)
            if suffix:
                form, end = form + suffix[0], suffix.end()
        if sign and sign != "+":
            form = "-" + form
        return self.finish(form, at, end, digits)

    def shared(self, form: str, end: int, at: int):
        """What makes a fraction or a mixed number of a whole one: the first form that follows its digits, and its end."""
        before = self.char(at - 1)
        if _is_space(before or "x"):
            before = self.char(at - 2)
        found = self.match("numbers.FRACTION", end)
        if found and before != "/":
            return f"{form}/{found[1]}", found.end()
        word, begin = self.next_word(end)
        if word in _numbers("PARTS") and (word.endswith("s") or form == "1"):
            return f"{form}/{_numbers('PARTS')[word]}", begin + len(word)
        found = self.match("numbers.VULGAR", end)
        if found:
            return f"{form} {self.script(found[1])}", found.end()
        found = self.match("numbers.MIXED", end)
        if found and int(found[1]) < int(found[2]):
            return f"{form} {found[1]}/{found[2]}", found.end()
        added = self.added(word, begin)
        return (f"{form} {added[0]}/{added[1]}", added[3]) if added else None

    def power(self, form: str, end: int) -> tuple:
        for name in ("TIMES_TEN", "EXPONENT"):
            found = self.match(f"numbers.{name}", end)
            if found:
                return f"{form}e{self.exponent(found.groups())}", found.end()
        found = form == "10" and self.match("numbers.LOWERED", end)
        if found:
            return f"10^-{found[1]}", found.end()
        found = self.match("numbers.POWER", end)
        if found and (re.fullmatch(r"[0-9]{1,2}", form) or not (self.char(end) and self.char(end) in "-⁺⁻⁰¹²³⁴⁵⁶⁷⁸⁹")):
            return f"{form}^{self.exponent(found.groups())}", found.end()
        return form, end

    def name(self, at: int):
        found = self.match("numbers.PART", at) or self.match("numbers.NAME", at)
        if found:
            return self.finish(found[0], at, found.end(), at)
        found = self.match("numbers.VAGUE", at)
        return found and self.finish("".join(" " if char in "-–" or char in SPACES else char for char in found[0].lower()), at, found.end(), at)

    # ---- numbers in words

    def word(self, at: int) -> str:
        found = self.match("numbers.WORDS", at) if 0 <= at < len(self.text) else None
        return found[0].lower() if found and not self.wordlike(found.end()) else ""

    def next_word(self, end: int) -> tuple:
        return (self.word(end + 1), end + 1) if self.match("numbers.GAP", end) else ("", end + 1)

    def after_part(self, end: int) -> bool:
        word, _ = self.next_word(end)
        return not word or word in constant("document.numbers.AFTER_PART")

    def added(self, word: str, at: int):
        """`and a half` behind a number: count, denominator, words, end."""
        if word != "and":
            return None
        first, begin = self.next_word(at + 3)
        count = 1 if first in ("a", "an") else _numbers("UNITS").get(first, 0)
        second, start = self.next_word(begin + len(first))
        size = _numbers("PARTS").get(second)
        if not count or not size or count >= size:
            return None
        end = start + len(second)
        if second in _numbers("ORDINALS") and not self.after_part(end):
            return None
        return count, size, [word, first, second], end

    def of_next(self, word: str, at: int) -> bool:
        """The "third" of "one third-party tool"."""
        return word in _numbers("ORDINALS") and self.char(at - 1) not in ("-", "–") and self.char(at + len(word)) in ("-", "–")

    def integer(self, word: str, at: int):
        """Words, value and the end of the last word that counts."""
        units, tens, bigs = _numbers("UNITS"), _numbers("TENS"), _numbers("BIG")
        words, total, group, room, big, end = [], 0, 0, 1000, 10**18, at
        while word:
            if word == "and":
                if not words or words[-1] not in bigs or self.added(word, at):
                    break
                word, at = self.next_word(at + 3)
                continue
            order = _numbers("ORDINALS").get(word) if words and word != "second" and not self.of_next(word, at) else None
            many = word.removesuffix("th") if group > 1 else word
            value = units.get(word, tens.get(word, order if order and order < 100 else None))
            empty = bool(words) and group == 0
            if value is not None:
                if value >= room or (value == 0 and words):
                    break
                group += value
                room = 10 if word in tens else 0
            elif many == "hundred":
                if group >= 100 or empty:
                    break
                group, room = max(group, 1) * 100, 100
            elif many in bigs:
                if bigs[many] >= big or empty:
                    break
                total, group, big = total + max(group, 1) * bigs[many], 0, bigs[many]
                room = 0 if many == "dozen" else 1000
            else:
                break
            words.append(word)
            end = at + len(word)
            if order:
                break
            word, at = self.next_word(end)
        return words, total + group, end

    def phrase(self, word: str, at: int, whole: bool):
        found = self.phrase_alone(word, at, whole)
        if not found or not found.share:
            return found
        many, end = self.whole(found.end)
        if not many:
            return found._replace(end=end)
        return found._replace(words=[*found.words, many], value=found.value * _numbers("BIG")[many], end=end)

    def phrase_alone(self, word: str, at: int, whole: bool):
        parts, ordinals = _numbers("PARTS"), _numbers("ORDINALS")
        end = at + len(word)
        following, begin = self.next_word(end)
        if word in ("a", "an"):
            if following in _FILLERS:
                following, begin = self.next_word(begin + len(following))
            behind = begin + len(following)
            if following in parts and (following not in ordinals or self.after_part(behind)):
                return Phrase(["a", following], Fraction(1, parts[following]), behind, share=True)
            return None
        factors = constant("document.numbers.FACTORS")
        if word in factors:
            (above, below), unit = factors[word]
            return Phrase([word], Fraction(int(above), int(below)), end, unit, int(below) > 1)
        groups = _numbers("GROUPS")
        if word in groups:
            counts = following == "of"
            if word == "score":
                counts = _ARTICLE.test(self.text[max(0, at - 3):at]) and named("document.numbers.MANY").test(self.text[end:end + 100])
            return Phrase([word], Fraction(groups[word]), end) if whole or counts else None
        if following == "of" and word in parts and self.text[max(0, at - 4):at].lower() != "the ":
            return Phrase(["a", word], Fraction(1, parts[word]), end, share=True)
        if ordinals.get(word, 0) > 3:
            return Phrase([word], Fraction(ordinals[word]), end)
        words, value, end = self.integer(word, at)
        if not words:
            return None
        units = _numbers("UNITS")
        following, begin = self.next_word(end)
        if following == "point":
            digits, stop = [], begin + 5
            word, place = self.next_word(stop)
            while units.get(word, 10) < 10:
                digits.append(word)
                stop = place + len(word)
                word, place = self.next_word(stop)
            if digits:
                decimals = Fraction(int("".join(str(units[digit]) for digit in digits)), 10 ** len(digits))
                return Phrase([*words, "point", *digits], value + decimals, stop, share=True)
        stop = begin + len(following)
        if following in parts and (value == 1 or following.endswith("s") or whole or self.char(end) == "-") and not self.of_next(following, begin):
            return Phrase([*words, following], Fraction(value, parts[following]), stop, share=True)
        added = self.added(following, begin)
        if added:
            return Phrase([*words, *added[2]], value + Fraction(added[0], added[1]), added[3], share=True)
        return Phrase(words, Fraction(value), end)

    def in_words(self, at: int, negative=True):
        if self.wordlike(at - 1):
            return None
        word = self.word(at)
        if not word:
            return None
        if named("document.numbers.RUN_TOGETHER").test(word):
            return self.finish(self.text[at:at + len(word)], at, at + len(word), at)
        if word in ("minus", "negative"):
            _, begin = self.next_word(at + len(word))
            if not negative or not self.match("numbers.GAP", at + len(word)):
                return None
            inner = self.numeral(begin) or self.in_words(begin, False)
            if not inner or inner.text.startswith("-"):
                return None
            small = "a" <= inner.text[0] <= "z"
            return inner._replace(text=("minus " if small else "-") + inner.text, start=at, begin=at)
        before = self.text[max(0, at - 4):at].lower()
        if before == "non-":
            return None
        if word == "one" and (re.fullmatch(r"(?:|.*[^a-z])no ", before) or self.next_word(at + 3)[0] in ("another", "of")):
            return None
        measured = self.unit(at + len(word)) if word in ("a", "an") else None
        if measured and self.match("numbers.AND_A_PART", measured[1]):
            return self.finish("one", at, at + len(word), at)
        found = self.phrase(word, at, False)
        return found and self.finish(" ".join(found.words), at, found.end, at, found.unit)

    def roman(self, at: int):
        found = self.match("numbers.ROMAN", at)
        if not found or not named("document.numbers.ROMAN_VALUE").test(found[0].upper()):
            return None
        text, end = found[0], found.end()
        small = re.fullmatch(r"[ivx]{2,}", text) and self.match("numbers.PLURAL" if len(text) == 2 else "numbers.SMALL_WORD", end)
        if _ROMAN.fullmatch(text) or self.match("numbers.ROMAN_CONTEXT", end) or small:
            return self.finish(text, at, end, at)
        return None

    def share(self, at: int):
        if not self.match("numbers.SHARE", at):
            return None
        begin = max(self.last, at - 40)
        found = _SHARED.search(self.text[begin:at])
        if not found or found[0] in _NO_SHARE:
            return None
        start, end = begin + found.start(), begin + found.end()
        return self.finish(found[0], start, end, start)

    def ranged(self, low: Token, high: Token) -> Token:
        """The first number of a range, which has the unit of the second: `5 to 10 ms`, and `2-3 million` as it stands."""
        magnified = named("document.numbers.MAGNIFIED")
        if magnified.test(low.text):
            return low
        before, gap = self.text[max(0, low.begin - 20):low.begin], self.text[low.to:high.start]
        larger = magnified.search(high.text)
        count = high.text[:larger.start()] if larger else high.text
        if not _DEVIATION.test(gap):
            one, two = value(low.text), value(count)
            if not named("document.numbers.RANGE").test(f"{before}#{gap}") or one is None or two is None or one >= two:
                return low
        written = self.text[high.start:high.end].lower()
        unclear = count != high.text and not re.search(r"[0-9]e", written) and not (re.search(r"[0-9][kmbt]$", written) and _NAMED.test(before))
        if not unclear and (low.unit is not None or high.unit is None):
            return low
        return low._replace(text=f"{low.text}-{high.text}" if unclear else low.text, unit=high.unit if low.unit is None else low.unit, to=high.to)

    def tokens(self) -> list:
        found, at = [], 0
        starts = named("document.numbers.POSSIBLE_START").of(self.text)
        while start := starts.search(self.text, at):
            at = start.start()
            token = self.numeral(at) or self.name(at) or self.in_words(at) or self.roman(at) or self.share(at)
            if token:
                if found:
                    found[-1] = self.ranged(found[-1], token)
                found.append(token)
                self.last = at = max(token.to, at + 1)
            else:
                at += 1
        return found


def _reduced(text: str) -> tuple:
    """Every run of whitespace as its first code point, and the offsets of what stayed."""
    kept, offsets = [], []
    for at, char in enumerate(text):
        if char in SPACES and at and text[at - 1] in SPACES:
            continue
        kept.append(char)
        offsets.append(at)
    return "".join(kept), offsets


@lru_cache(4096)
def read(text: str) -> tuple:
    """All tokens and all rows of a text, with offsets in it."""
    kept, offsets = _reduced(text)
    reader = _Reader(fold(kept))
    found = reader.tokens()

    def place(start: int, end: int) -> tuple:
        return offsets[start], offsets[end - 1] + 1
    tokens = []
    for token in found:
        start, end = place(token.start, token.end)
        begin, to = place(token.begin, token.to)
        tokens.append(Token(token.text, token.unit, start, end, begin, to))
    rows, previous = [], None
    for index, (one, two) in enumerate(zip(found, found[1:])):
        between = _joint(reader.text, one, two)
        if between is None:
            continue
        end, to = tokens[index + 1].end, tokens[index + 1].to
        if previous == index:
            rows[-1] = rows[-1]._replace(text=rows[-1].text + between + two.text, end=end, to=to)
        else:
            rows.append(Row(one.text + between + two.text, tokens[index].start, end, tokens[index].begin, to))
        previous = index + 1
    return tuple(tokens), tuple(rows)


def _joint(text: str, one: Token, two: Token):
    """What joins two neighbours into a row, or None."""
    between = text[one.end:two.start]
    joined = named("document.numbers.SPOKEN_JOINT").test(between)
    if not joined and named("document.numbers.JOINT").test(between):
        numerals = one.text[0] in "0123456789-." and two.text[0] in "0123456789-.^_"
        joined = numerals or two.text.removesuffix("s") in _numbers("BIG")
    if not joined and not named("document.numbers.SPLIT_GROUP").at(text, one.start):
        return None
    return _reduced(between)[0].translate({ord(char): " " for char in SPACES})


def recorded(text: str) -> list:
    """The pairs that `fragments.segmented` holds for a text: tokens, then rows."""
    tokens, rows = read(text)
    return [[token.text, token.unit] for token in tokens] + [[row.text, None] for row in rows]


@lru_cache(4096)
def value(form: str):
    """The number behind a form, or None."""
    for minus in ("-", "minus "):
        if form.startswith(minus):
            inner = value(form[len(minus):])
            return None if inner is None else -inner
    found = _DECIMAL.fullmatch(form)
    if found and (found[1] or found[2]):
        digits = (found[1] or "").replace(",", "")
        amount = Fraction(int(digits or "0")) + (Fraction(int(found[2]), 10 ** len(found[2])) if found[2] else 0)
        power = _POWERS.get(found[3], 0) + int(found[4] or 0)
        return amount * Fraction(10) ** power
    found = _PART.fullmatch(form)
    if found:
        return None if int(found[3]) == 0 else (int(found[1] or 0) + Fraction(int(found[2]), int(found[3]))) * _numbers("BIG").get(found[4], 1)
    reader = _Reader(form)
    word = reader.word(0)
    phrase = word and reader.phrase(word, 0, True)
    return phrase.value if phrase and phrase.end == len(form) else None


def _lettered(form: str) -> bool:
    return form[:1].isascii() and form[:1].isalpha()


def same(one: str, two: str) -> bool:
    if one == two:
        return True
    if not _lettered(one) and not _lettered(two):
        return False
    first = value(one)
    return first is not None and first == value(two)


def problem(form: str, unit, evidence: list):
    """What is wrong with a number of a sentence, given the numbers of the evidence, or None."""
    units = [other for text, other in evidence if same(form, text)]
    if not units:
        return "number_missing"
    if unit is not None and None not in units and unit not in units:
        return "unit_conflict"
    return None


def differs(tokens: list, evidence: list) -> bool:
    """Whether the evidence has one of these numbers, and never with the unit that it has here (`unit_differs`)."""
    for token in tokens:
        units = [other for text, other in evidence if same(token.text, text)]
        if units and token.unit not in units:
            return True
    return False

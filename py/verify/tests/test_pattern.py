# SPDX-License-Identifier: Apache-2.0
"""Patterns of ECMAScript 2024 with the engine of Python."""

import json
import shutil
import subprocess
import unittest

from support import CONFORMANCE

from keraia_verify.data import table
from keraia_verify.pattern import pattern

SAMPLES = [
    "Smith and his team report 3.5 ms (Jones et al., 2019) and 10 %.", "", " ", "a", "É", "see Müller and Ångström 1999, 12, 345-350",
    "\u017fee doi 10.1000/x K\u212a", "It costs $5, 1 000 000 € or 1/2 — [3, 4] \u00b2\u00b3 x^2", "Лев Толстой и Ünïcode \U0001D11E 𝒳 text",
    "He said \u201cno\u201d; [verified D] *two words* _one two_ && ** two words **", "arXiv:1706.03762v5 [cs.CL] cs.CL/0101001",
    "a\u00a0b\u2009c\ufeffd\u0085e\u2028f\nend.", "Kaplan J, McCandlish S, Henighan T", "10\u00b712 twenty-five and a half percent",
    "\U0001F600 [ [[e:00000 \"a b c\" … \"d\"]] ]", "vol. 12(3) pp. 4 patent US 1234567 \u0345\u1e9e\u00df", "Van der Berg, A. B. and O\u2019Neil's paper",
    "x" * 70 + " Lu" + "u" * 40 + " and his lab", "retracted article: The title", "Second Edition, revised ed.", "Wei-Lin Zhang", "\u0130\u0131iI",
]


def patterns(value, name=""):
    if isinstance(value, dict) and set(value) == {"pattern", "flags"}:
        yield name, value["pattern"], value["flags"]
    elif isinstance(value, (dict, list)):
        for key, inner in value.items() if isinstance(value, dict) else enumerate(value):
            yield from patterns(inner, f"{name}.{key}")


PROGRAM = """
const { patterns, samples } = JSON.parse(require("fs").readFileSync(0, "utf8"));
const places = (text, unit) => [...text.slice(0, unit)].length;
console.log(JSON.stringify(patterns.map(([source, flags]) => samples.map((text) => {
  const all = new RegExp(source, flags.replace(/[gy]/g, "") + "g");
  return [...text.matchAll(all)].map((m) => [places(text, m.index), m[0], ...m.slice(1).map((g) => g ?? null)]);
}))));
"""


class PatternTest(unittest.TestCase):
    @unittest.skipUnless(shutil.which("node"), "needs node to compare with")
    def test_every_published_pattern_matches_what_ecmascript_matches(self):
        """PY-02"""
        words = [entry.get("text", "") for name in ("linters", "numbers", "places") for part in json.loads((CONFORMANCE / f"vectors/{name}.json").read_text()).values()
                 if isinstance(part, list) for entry in part if isinstance(entry, dict)]
        samples = SAMPLES + [text for text in words if isinstance(text, str)][:150]
        found = list(patterns(table("constants.json")))
        self.assertGreater(len(found), 150)
        answer = subprocess.run(["node", "-e", PROGRAM], input=json.dumps({"patterns": [entry[1:] for entry in found], "samples": samples}),
                                capture_output=True, text=True, check=True)
        for (name, source, flags), expected in zip(found, json.loads(answer.stdout)):
            compiled = pattern(source, flags)
            for text, matches in zip(samples, expected):
                here = []
                for match in compiled.all(text):
                    groups = [match.group(number) for number in range(1, match.re.groups + 1)]
                    here.append([match.start(), match.group(0), *groups])
                self.assertEqual(here, matches, (name, text))

    def test_a_dollar_never_matches_before_a_final_line_feed(self):
        self.assertFalse(pattern("^a$").test("a\n"))

    def test_digits_words_and_spaces_are_those_of_ecmascript(self):
        self.assertFalse(pattern(r"^\d$").test("\u0663"))
        self.assertFalse(pattern(r"^\w$").test("é"))
        self.assertTrue(pattern(r"^\s$").test("\ufeff"))
        self.assertFalse(pattern(r"^\s$").test("\u0085"))
        self.assertTrue(pattern(r"\bé").test("aé"))

    def test_a_match_at_a_place_begins_there_and_sees_what_stands_before(self):
        self.assertIsNone(pattern("(?<!a)b", "y").at("ab", 1))
        self.assertIsNone(pattern("b", "y").at("ab", 0))
        self.assertEqual(pattern("(?<=a)b", "y").at("ab", 1).end(), 2)

    def test_offsets_count_code_points_also_without_the_flag_u(self):
        found = pattern("b").search("\U0001D11Eab")
        self.assertEqual((found.start(), found.end()), (2, 3))
        self.assertEqual(pattern(r"[^b]", "g").replace("\U0001D11Eb", "-"), "--b")

    def test_a_lookbehind_may_have_any_length(self):
        behind = pattern(r"(?<=\p{Lu}[\p{L}]*\s)x", "u")
        self.assertTrue(behind.test("A" + "b" * 3000 + " x"))
        self.assertFalse(behind.test("b" * 3000 + " x"))

    def test_it_refuses_what_it_does_not_know(self):
        for source in ("(", "a)", r"\q", "[a"):
            with self.assertRaises((ValueError, IndexError)):
                pattern(source)


if __name__ == "__main__":
    unittest.main()

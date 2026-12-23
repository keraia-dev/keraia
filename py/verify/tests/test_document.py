# SPDX-License-Identifier: Apache-2.0
"""Annex A against the published vectors."""

import unittest
from fractions import Fraction

from support import vectors

from keraia_verify import cm, lint, numbers, places, segments, uni


class NumbersTest(unittest.TestCase):
    data = vectors("numbers")

    def test_the_numbers_of_a_text(self):
        """PY-06"""
        for case in self.data["tokens"]:
            with self.subTest(case["text"]):
                tokens, _ = numbers.read(case["text"])
                self.assertEqual([[t.text, t.unit, t.start, t.end, t.begin, t.to] for t in tokens], case["tokens"])
                self.assertEqual(numbers.recorded(case["text"]), case["recorded"])

    def test_the_value_of_a_form(self):
        for form, expected in self.data["values"].items():
            self.assertEqual(numbers.value(form), expected and Fraction(int(expected[0]), int(expected[1])), form)

    def test_a_number_of_a_sentence_against_the_evidence(self):
        for case in self.data["compared"]:
            found = [[t.text, p] for t in numbers.read(case["text"])[0] if (p := numbers.problem(t.text, t.unit, self.data["evidence"]))]
            self.assertEqual(found, case["problems"], case["text"])
            self.assertEqual(numbers.differs(numbers.read(case["text"])[0], self.data["evidence"]), case["differs"], case["text"])

    def test_a_term_of_the_glossary_hides_a_number(self):
        for case in self.data["masked"]:
            self.assertEqual(lint.mask(case["text"], self.data["glossary"]), case["masked"], case["text"])


class PlacesTest(unittest.TestCase):
    data = vectors("places")

    def test_cuts_inside_words(self):
        """PY-07"""
        text = self.data["text"]
        for name, compounds in (("inside", True), ("insideWithoutCompounds", False)):
            border = places.cuts(text, compounds)
            self.assertEqual([at for at in range(len(text) + 1) if border.inside(at)], [int(at) for at in self.data[name].split()])

    def result(self, found, case):
        text = self.data["text"]
        if isinstance(found, str):
            self.assertEqual(found, case.get("reason"), case)
        else:
            self.assertEqual({"start": found[0], "end": found[1]}, case.get("span"), case)
            if "words" in case:
                self.assertEqual(text[found[0]:found[1]], case["words"])

    def test_anchors(self):
        for case in self.data["anchors"]:
            self.result(places.locate(self.data["text"], case["anchor"]), case)

    def test_values(self):
        text = self.data["text"]
        for case in self.data["values"]:
            self.result(places.locate_value(text, numbers.read(text)[0], case["value"], case.get("within")), case)


class LineTest(unittest.TestCase):
    def test_the_grammar(self):
        """PY-08"""
        for case in vectors("lines")["lines"]:
            line = case["line"]
            line = line if isinstance(line, str) else line["repeat"] * line["times"]
            with self.subTest(line[:80]):
                try:
                    found = cm.parse(line)._asdict()
                except cm.Refused as refused:
                    self.assertEqual(refused.reason, case.get("reason"))
                else:
                    expected = case.get("parsed")
                    if expected and expected["content"] == "one text":  # written for a long line, whose content would be as long
                        expected = expected | {"content": [{"t": "text", "s": line}]}
                    self.assertEqual(found, expected)


class LintTest(unittest.TestCase):
    data = vectors("linters")

    def test_citations(self):
        """PY-09"""
        for case in self.data["citations"]:
            found = lint.citations(case["text"], self.data["authors"])
            self.assertEqual([list(entry) for entry in found], case["found"], case["text"])

    def test_quotations_and_marks(self):
        for name, run in (("quotations", lint.quotations), ("marks", lint.glyphs)):
            for case in self.data[name]:
                for language in case.keys() - {"text"}:
                    self.assertEqual([list(entry) for entry in run(case["text"], language == "en")], case[language], (case["text"], language))

    def test_fold(self):
        for case in self.data["folded"]:
            self.assertEqual(uni.fold(case["text"]), case["folded"])


class SegmentsTest(unittest.TestCase):
    data = vectors("segments")

    def test_fragments(self):
        """PY-10"""
        for case in self.data["cases"]:
            found = segments.fragments(case["text"], case["structure"], case["access"])
            self.assertEqual(found, case["fragments"])

    def test_which_texts_can_be_used(self):
        for case in self.data["problems"]:
            self.assertEqual(segments.usable(case["input"]["text"], case["input"]), case["usable"], case)


if __name__ == "__main__":
    unittest.main()

# SPDX-License-Identifier: AGPL-3.0-only
import time
import unicodedata
import unittest

from keraia_workers.text import CITATION, citations, clean, reference_list, section_kind, sections


class Clean(unittest.TestCase):
    def test_changes_the_form_of_text_and_not_its_meaning(self) -> None:
        cases = {
            "e\u0301": "é", "ﬁnd oﬃce ﬂow": "find office flow", "co\u00adoperate": "cooperate", "a\r\nb\rc\u2028d\x0ce": "a\nb\nc\nd\ne", "a\tb": "a b",
            "10² µm −5 ½": "10² µm −5 ½", "x\x01y\x07": "xy", "a\u200bb\u202ec\U000e0041": "abc", "\ud800x\uffff": "x",
        }  # fmt: skip
        for source, expected in cases.items():
            with self.subTest(ascii(source)):
                self.assertEqual(clean(source), expected)
                self.assertTrue(unicodedata.is_normalized("NFC", clean(source)))
                self.assertEqual(clean(clean(source)), clean(source))


class Kinds(unittest.TestCase):
    def test_titles(self) -> None:
        cases = {
            "Abstract": "abstract", "1 Introduction": "introduction", "I. INTRODUCTION": "introduction", "2. Related Work": "related", "Literature Review": "related", "Background": "background",
            "Materials and Methods": "method", "3 Methodology": "method", "4 Experiments": "experiments", "Experimental Setup": "experiments", "4.2 Main Results": "results",
            "Results and Discussion": "results", "Discussion": "discussion", "Limitations": "discussion", "Conclusions and Future Work": "conclusion", "References": "references", "BIBLIOGRAPHY": "references",
            "Appendix A. Proofs": "appendix", "Supporting information": "appendix", "A Sparse Encoder": "other", "Resultant forces": "other", "In Search of Results": "other",
        }  # fmt: skip
        self.assertEqual({title: section_kind(title) for title in cases}, cases)


class Citations(unittest.TestCase):
    def found(self, text: str) -> list[str]:
        return [text[start:end] for start, end in citations(text)]

    def test_markers(self) -> None:
        cases = {
            "as shown [12] and [3, 5–7]\nand [1;2].": ["[12]", "[3, 5–7]", "[1;2]"],
            "was found (Smith, 2020) and (see van der Berg et al., 2019a; Li and Wu, 2021, p. 4).": ["(Smith, 2020)", "(see van der Berg et al., 2019a; Li and Wu, 2021, p. 4)"],
            "Nakano et al. (2021) and Smith and Jones (2019, 2020) agree with O'Neil (2018).": ["Nakano et al. (2021)", "Smith and Jones (2019, 2020)", "O'Neil (2018)"],
            "in earlier studies.¹² The area of 5 m² and x² in 2020 (n = 2019)": ["¹²"],
            "the range [0.1, 0.5], item [a], (Figure 3), (in 2020) and f(1999)": [],
            "a list [12\n\n13] over a paragraph": [],
        }  # fmt: skip
        for text, expected in cases.items():
            with self.subTest(text):
                self.assertEqual(self.found(text), expected)

    def test_hostile_text_does_not_take_long(self) -> None:
        started = time.monotonic()
        for text in ("(" * 20_000, "(Aa, " * 10_000, "A" * 50_000, "[1," * 20_000, "(Smith and " * 8_000, "Aa Aa " * 10_000):
            CITATION.findall(text)
        self.assertLess(time.monotonic() - started, 10)


class References(unittest.TestCase):
    def test_a_numbered_list_without_a_title_is_found_at_the_end_only(self) -> None:
        entries = "\n".join(f"[{number}] A. Author. A title. 2020." for number in range(1, 9))
        text = "Some text of the paper. " * 40 + "\n" + entries
        self.assertEqual(reference_list([], text), [text.index("[1]"), len(text)])
        self.assertIsNone(reference_list([], entries + "\n" + "More text. " * 100))
        self.assertIsNone(reference_list([], "Some text. " * 40 + "\n1. first\n2. second\n"))

    def test_sections_without_titles(self) -> None:
        self.assertEqual(sections([], 10), [])


if __name__ == "__main__":
    unittest.main()

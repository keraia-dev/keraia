# SPDX-License-Identifier: AGPL-3.0-only
"""Facts about real papers, read off the printed pages and compared with what the extractors return."""

import re
import unicodedata
import unittest
from typing import Any

from keraia_workers import markup, pdf
from papers import PAPERS, paper

RESULTS: dict[str, dict[str, Any]] = {}


def extracted(name: str) -> dict[str, Any]:
    if name not in RESULTS:
        RESULTS[name] = pdf.extract(paper(name)) if name.endswith(".pdf") else markup.arxiv_html(paper(name))
    return RESULTS[name]


def flat(text: str) -> str:
    return re.sub(r"\s+", " ", text)


class Papers(unittest.TestCase):
    def test_sentences_can_be_quoted(self) -> None:
        sentences = {
            "two-columns.pdf": [
                "For example, on the ELI5 dataset, even the best models lack complete citation support 50% of the time.",
                "We design automatic evaluation methods in three dimensions: fluency, correctness, and citation quality.",
                "improving the ability to synthesize information from multiple sources.¹ 1 Introduction",
            ],
            "formulas.pdf": [
                "For m = 1 the algorithm has minimum total cost, whereas for m = k the number of iterations is minimized, and the resulting algorithm is known as Stochastic Beam Search.",
                "Using inverse transform sampling, this noise is generated as",
                "without constructing complete tree 𝑝(𝐴) 𝑝(𝐶|𝐴)",
            ],
            "medicine.pdf": [
                "HUVEC cultures were stimulated for 20 hours with atorvastatin (5 μM; 2793 ng/mL), rosuvastatin (10 μM; 4815 ng/mL), ezetimibe (1.22 μM; 500 ng/mL)",
                "administration decreased the integrity of the HUVEC monolayer after 12 hours (0.41 ± 0.04, p<0.001) and 24 hours (0.20 ± 0.03, p<0.001)",
            ],
            "latexml.html": ["does very well on faithfulness (4.619) and relevance (4.857), showing the promise of smaller architectures that have been well optimized."],
        }
        for name, expected in sentences.items():
            text = flat(extracted(name)["text"])
            for sentence in expected:
                with self.subTest(name, sentence=sentence[:40]):
                    self.assertEqual(text.count(sentence), 1)

    def test_sections(self) -> None:
        expected = {
            "two-columns.pdf": [("Abstract", "abstract"), ("1 Introduction", "introduction"), ("3.2 Correctness", "other"), ("5 Experiments", "experiments"), ("5.1 Main Results", "results"), ("5.4 Other Ablations", "experiments"), ("7 Related Work", "related"), ("8 Conclusion", "conclusion"), ("References", "references"), ("A Generating Claims for ELI5", "appendix"), ("G.2 Effect of Instructions", "appendix")],
            "formulas.pdf": [("Abstract", "abstract"), ("1. Introduction", "introduction"), ("2.3. The Gumbel-Max Trick", "background"), ("3.7. Bounding of the Queue Size at k", "other"), ("5.1.2. Number of Iterations", "experiments"), ("7. Discussion", "discussion"), ("References", "references")],
            "medicine.pdf": [("Abstract", "abstract"), ("Introduction", "introduction"), ("Results", "results"), ("Discussion", "discussion"), ("Conclusions", "conclusion"), ("Materials and methods", "method"), ("Supporting information", "appendix"), ("References", "references")],
            "latexml.html": [("Abstract", "abstract"), ("I Introduction", "introduction"), ("II-B1 NLP Tasks", "method"), ("III-A2 Answer Faithfulness", "results"), ("IV Discussion", "discussion"), ("V Conclusions", "conclusion"), ("References", "references")],
        }
        for name, titles in expected.items():
            found = [(part["label"], part["kind"]) for part in extracted(name)["sections"]]
            with self.subTest(name):
                self.assertEqual([title for title in found if title in titles], titles, "all of them, and in this order")
        self.assertEqual(len(extracted("two-columns.pdf")["sections"]), 40)
        self.assertEqual(len(extracted("medicine.pdf")["sections"]), 9)

    def test_the_reference_list_is_exactly_the_reference_list(self) -> None:
        for name, first, last, after in [
            ("two-columns.pdf", "Bernd Bohnet", "(EMNLP), pages 5657–5673.", "A Generating Claims for ELI5"),
            ("formulas.pdf", "", "", ""),
            ("medicine.pdf", "1. Geovanini GR", "", ""),
            ("latexml.html", "[1] M. A. K. Raiaan", "", ""),
        ]:
            result = extracted(name)
            start, end = result["references"]
            entries = result["text"][start:end]
            with self.subTest(name):
                self.assertTrue(entries.startswith(("References\n\n" + first)))
                self.assertTrue(entries.rstrip().endswith(last))
                self.assertTrue(result["text"][end:].startswith(after) and (after or end == len(result["text"])))

    def test_pages(self) -> None:
        self.assertEqual({name: len(extracted(name)["pages"]) for name in PAPERS}, {"two-columns.pdf": 24, "formulas.pdf": 36, "medicine.pdf": 13, "latexml.html": 0})
        text, pages = extracted("medicine.pdf")["text"], extracted("medicine.pdf")["pages"]
        self.assertIn("At a concentration of 10 μg/mL (24.83 μM)", text[slice(*pages[2])])

    def test_citation_markers(self) -> None:
        def markers(name: str) -> list[str]:
            result = extracted(name)
            return [flat(result["text"][start:end]) for start, end in result["citations"]]

        for name, some in {"two-columns.pdf": ["(Ji et al., 2023)", "Nakano et al. (2021)", "(Stelmakh et al., 2022)"], "formulas.pdf": ["(Gumbel, 1954; Maddison et al., 2014)", "Maddison et al. (2014)"], "medicine.pdf": ["[3–5]", "[12]"], "latexml.html": ["[1]", "[6]"]}.items():
            with self.subTest(name):
                self.assertLessEqual(set(some), set(markers(name)))

    def test_nothing_is_hidden_in_an_honest_paper(self) -> None:
        self.assertEqual({name: extracted(name)["hidden"]["chars"] for name in PAPERS}, dict.fromkeys(PAPERS, 0))

    def test_the_result_keeps_the_promises_of_the_schema(self) -> None:
        for name in PAPERS:
            result = extracted(name)
            text = result["text"]
            with self.subTest(name):
                self.assertTrue(unicodedata.is_normalized("NFC", text))
                self.assertNotRegex(text, r"[\x00-\x09\x0b-\x1f\x7f-\x9f\u00ad\ufb00-\ufb06\ufffe\ud800-\udfff]")
                for ranges in (result["pages"], result["citations"], [[part["start"], part["end"]] for part in result["sections"]]):
                    ends = [0] + [end for _, end in ranges]
                    self.assertTrue(all(ends[i] <= start <= end <= len(text) for i, (start, end) in enumerate(ranges)))


if __name__ == "__main__":
    unittest.main()

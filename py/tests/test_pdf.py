# SPDX-License-Identifier: AGPL-3.0-only
import unittest

from keraia_workers import pdf as module
from keraia_workers.rpc import UNSUPPORTED, Failure
from pdfs import lines, pdf, text

BODY = "The method was tested on three data sets of moderate size and it\nreached an accuracy that is higher than that of all the baselines.\nWe repeat each run and report the mean of all of them in a table."


class Hidden(unittest.TestCase):
    """A text that no reader sees must not reach a model as part of a paper."""

    def gone(self, extra: str, words: int = 1) -> None:
        result = module.extract(pdf(lines(BODY) + extra))
        self.assertNotIn("secret", result["text"].replace(" ", "").lower())
        self.assertIn("The method was tested", result["text"])
        self.assertGreaterEqual(result["hidden"]["elements"], 1)
        self.assertGreaterEqual(result["hidden"]["chars"], 6 * words)

    def test_text_that_leaves_no_mark_on_the_page_is_left_out_and_counted(self) -> None:
        cases = {
            "white": text(60, 500, "secret order", before="1 1 1 rg"),
            "almost white": text(60, 500, "secret order", before="0.97 0.97 0.97 rg"),
            "microscopic": text(60, 500, "secret order", size=0.3),
            "outside the page": text(60, 900, "secret order"),
            "under a white box": text(60, 500, "secret order") + "q 1 1 1 rg 50 490 200 30 re f Q\n",
            "drawn in the invisible mode": text(60, 500, "secret order", before="3 Tr"),
            "white on white between black words": text(60, 500, "Results"), 
        }
        cases["white on white between black words"] += text(100, 500, "secret", before="1 1 1 rg") + text(140, 500, "are given below")
        for name, extra in cases.items():
            with self.subTest(name):
                self.gone(extra)

    def test_a_clean_page_has_nothing_hidden(self) -> None:
        self.assertEqual(module.extract(pdf(lines(BODY)))["hidden"], {"elements": 0, "chars": 0})

    def test_what_a_reader_sees_stays(self) -> None:
        cases = {
            "white on black": ("q 0 0 0 rg 50 490 200 30 re f Q\n" + text(60, 500, "visible heading", before="1 1 1 rg"), "visible heading"),
            "grey": (text(60, 500, "visible note", before="0.6 0.6 0.6 rg"), "visible note"),
            "thin signs": (text(60, 500, "from - 5 to | 7 . and _ 3"), "from - 5 to | 7 . and _ 3"),
            "small print": (text(60, 500, "visible footnote", size=5), "visible footnote"),
        }
        for name, (extra, expected) in cases.items():
            with self.subTest(name):
                result = module.extract(pdf(lines(BODY) + extra))
                self.assertIn(expected, result["text"])
                self.assertEqual(result["hidden"]["elements"], 0)

    def test_the_text_layer_of_a_scan_is_its_text(self) -> None:
        page = "".join(text(60, 740 - 12 * index, line, before="3 Tr") + f"q 60 {740 - 12 * index} 300 5 re f Q\n" for index, line in enumerate(BODY.split("\n")))
        self.assertIn("The method was tested on three data sets", module.extract(pdf(page))["text"])


class Numbers(unittest.TestCase):
    def test_raised_and_lowered_digits_do_not_join_the_line(self) -> None:
        def after(base: str, script: str, rise: float, rest: str = "") -> str:
            return module.extract(pdf(lines(BODY) + f"BT /F1 10 Tf 60 500 Td ({base}) Tj /F1 6 Tf {rise} Ts ({script}) Tj /F1 10 Tf 0 Ts ({rest}) Tj ET\n"))["text"]

        self.assertIn("a rate of 10⁻³ per step", after("a rate of 10", "-3", 4, " per step"))
        self.assertIn("accuracy of 94.¹² We", after("accuracy of 94.", "12", 4, " We"))
        self.assertIn("CO₂ and more", after("CO", "2", -2, " and more"))
        self.assertIn("in 103 cases", after("in 10", "3", 0, " cases"), "smaller digits on the line are digits")

    def test_no_sign_of_a_formula_is_lost(self) -> None:
        def read(meaning: str) -> str:
            return module.extract(pdf(text(60, 500, "for A = 2 and B"), meaning={"A": meaning}))["text"]

        # PDFium gives a letter outside the first plane in two halves, and neither is a letter.
        self.assertEqual(read("\U0001d465"), "for \U0001d465 = 2 and B")
        self.assertEqual(read("\U0001d7cf\U0001d7d0"), "for \U0001d7cf\U0001d7d0 = 2 and B")
        # Old TeX fonts say 0x14 for "less or equal" and 0x0C for "fi". Which one is unknown, but not that there is a sign.
        for code in ("\x01", "\x02", "\x0c", "\x14", "\x85", "\ud835"):
            with self.subTest(code):
                self.assertEqual(read(code), "for \ufffd = 2 and B")


class Lines(unittest.TestCase):
    def test_a_word_is_joined_only_if_the_document_has_it(self) -> None:
        result = module.extract(pdf(lines("It improves calibration in both of the settings we look at. A cali-\nbration curve is shown for the well-\nknown data and for the zero-\nshot case in the appendix of the text.")))
        self.assertIn("A calibration curve", result["text"])
        self.assertIn("well-known data and for the zero-shot case", result["text"])

    def test_paragraphs_are_separated_by_an_empty_line_and_lines_by_a_break(self) -> None:
        body = lines(BODY) + lines(BODY.replace("The method", "Another way"), top=690)
        self.assertEqual(module.extract(pdf(body))["text"], f"{BODY}\n\n{BODY.replace('The method', 'Another way')}")

    def test_running_heads_and_page_numbers_do_not_cut_a_sentence(self) -> None:
        first, second = BODY.split("\n")[:2]
        pages = [text(200, 780, f"A Running Head {number}") + lines(f"{BODY}\n{first}") + text(300, 30, str(number)) for number in range(1, 5)]
        pages[1] = pages[1].replace("The method was tested on three", second[:20], 1)
        result = module.extract(pdf(*pages))
        self.assertNotIn("Running Head", result["text"])
        self.assertIn(f"moderate size and it\n{second[:20]}", result["text"])

    def test_pages_cover_the_text(self) -> None:
        result = module.extract(pdf(lines(BODY), "", lines(BODY)))
        (a, b), (c, d), (e, f) = result["pages"]
        self.assertEqual([a, d - c, f], [0, 0, len(result["text"])])
        self.assertTrue(result["text"][a:b].startswith("The method") and result["text"][e:f].startswith("The method") and b == c and d == e)


class Structure(unittest.TestCase):
    def paper(self, *titles: str, font: int = 2, outline: list[tuple[str, int]] | None = None) -> dict:
        page, y = "", 760.0
        for title in titles:
            page += text(60, y, title, 12 if font == 2 else 10, font)
            page += lines(BODY, top=y - 20)
            y -= 80
        return module.extract(pdf(page, outline=outline))

    def labels(self, result: dict) -> list[tuple[str, str]]:
        return [(part["label"], part["kind"]) for part in result["sections"]]

    def test_sections_by_number_and_by_name(self) -> None:
        result = self.paper("Abstract", "1 Introduction", "2 Related Work", "2.1 Decoding", "3 A Sparse Encoder", "References", "A Prompts")
        kinds = ["abstract", "introduction", "related", "related", "other", "references", "appendix"]
        self.assertEqual([kind for _, kind in self.labels(result)], kinds)
        start, end = result["references"]
        self.assertTrue(result["text"][start:end].startswith("References") and result["text"][end:].startswith("A Prompts"))
        for before, after in zip(result["sections"], result["sections"][1:], strict=False):
            self.assertEqual(before["end"], after["start"])

    def test_a_word_in_the_text_is_no_title(self) -> None:
        result = module.extract(pdf(lines("These are the\nresults\nand the\nReferences.\nof this work.")))
        self.assertEqual(self.labels(result), [])

    def test_the_reference_list_is_found_even_if_its_title_looks_like_text(self) -> None:
        result = self.paper("References", font=1)
        self.assertEqual(self.labels(result), [("References", "references")])

    def test_bookmarks_confirm_titles_that_are_on_the_page(self) -> None:
        result = self.paper("Sampling without replacement", "Not in the outline", font=1, outline=[("Sampling without replacement", 0), ("Only in the outline", 0)])
        self.assertEqual(self.labels(result), [("Sampling without replacement", "other")])


class Refusals(unittest.TestCase):
    def test_what_is_no_pdf_is_an_answer_and_not_a_crash(self) -> None:
        page = lines(BODY)
        cases = {
            "empty": b"", "a web page": b"<html></html>", "no objects": b"%PDF-1.7\n%%EOF", "cut": pdf(page)[:200], "zeros": bytes(1 << 20), "no pages": pdf(),
            "locked": pdf(page, password=b"secret"), "a page that is not there": pdf(page, page, missing=1), "pages that are not there": pdf(page, missing=100_000),
        }  # fmt: skip
        for name, data in cases.items():
            with self.subTest(name), self.assertRaises(Failure) as caught:
                module.extract(data)
            self.assertEqual(caught.exception.code, UNSUPPORTED, name)

    def test_a_file_that_opens_without_a_password_is_read(self) -> None:
        self.assertEqual(module.extract(pdf(lines(BODY), password=b""))["text"], BODY)

    def test_a_long_file_and_a_huge_page(self) -> None:
        self.assertEqual(len(module.extract(pdf(*[lines(BODY)] * 1_000))["pages"]), 1_000)
        huge = pdf(lines(BODY)).replace(b"[0 0 600 800]", b"[0 0 9e9 9e9]")
        self.assertLess(len(module.extract(huge)["text"]), 1_000)

    def test_the_same_bytes_give_the_same_result(self) -> None:
        data = pdf(lines(BODY), lines(BODY))
        self.assertEqual(module.extract(data), module.extract(data))


if __name__ == "__main__":
    unittest.main()

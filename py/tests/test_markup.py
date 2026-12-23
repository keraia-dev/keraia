# SPDX-License-Identifier: AGPL-3.0-only
import time
import unicodedata
import unittest

from keraia_workers.markup import arxiv_html, html


def text_of(body: str) -> str:
    return html(body.encode())["text"]


class Visible(unittest.TestCase):
    def test_blocks_become_paragraphs_and_white_space_is_one_space(self) -> None:
        page = "<h1>Title</h1><p>One  <b>bold</b>\n word.<br>Next line</p><ul><li>first<li>second</ul><table><tr><td>a<td>1.5</tr><tr><th>b</th><td>2</td></tr></table><pre>x\n  y</pre>tail"
        self.assertEqual(text_of(page), "Title\n\nOne bold word.\nNext line\n\nfirst\n\nsecond\n\na 1.5\n\nb 2\n\nx\n  y\n\ntail")

    def test_code_and_chrome_are_dropped_without_a_word(self) -> None:
        result = html(b"<title>A page</title><style>p{}</style><script>var x = '<p>no</p>';</script><noscript>no</noscript><!-- no --><template><p>no</p></template><nav>no</nav><p>yes</p><button>no</button>")
        self.assertEqual((result["text"], result["hidden"], result["page"]["title"]), ("yes", {"elements": 0, "chars": 0}, "A page"))

    def test_raised_digits_stay_apart_from_the_number_before_them(self) -> None:
        self.assertEqual(text_of("<p>10<sup>-3</sup> of H<sub>2</sub>O, 94<sup><a>12</a></sup>, 20<sup>th</sup></p>"), "10⁻³ of H₂O, 94¹², 20th")

    def test_text_is_normalized_across_elements(self) -> None:
        text = text_of("<p>cafe<b>&#x301;</b> ﬁnd</p>")
        self.assertEqual(text, "café find")
        self.assertTrue(unicodedata.is_normalized("NFC", text))

    def test_encodings(self) -> None:
        self.assertEqual(html("<meta charset=windows-1251><p>Привет".encode("cp1251"))["text"], "Привет")
        self.assertEqual(html('<meta http-equiv="Content-Type" content="text/html; charset=ISO-8859-1"><p>“é”'.encode("cp1252"))["text"], "“é”")
        self.assertEqual(html("\ufeff<p>é".encode())["text"], "é")
        self.assertEqual(html(b"<meta charset=unicode_escape><p>\\u0041\xff")["text"], "\\u0041\ufffd")
        for unknown in ("windows-9999", "iso-8859-99", "koi8-x", ""):
            self.assertEqual(html(f'<meta charset="{unknown}"><p>é'.encode())["text"], "é", "a label that nobody knows is no reason to give up")
        # Browsers read these labels as the larger set of the vendor, and pages rely on it.
        for label, codec, body in (("gb2312", "gbk", "中文镕"), ("shift_jis", "cp932", "日本①"), ("euc-kr", "cp949", "한국똠"), ("windows-874", "cp874", "ไทย–")):
            self.assertEqual(html(f"<meta charset={label}><p>{body}".encode(codec))["text"], body)


class Hidden(unittest.TestCase):
    def test_what_the_page_hides_is_left_out_and_counted(self) -> None:
        for attributes in (
            "hidden", 'aria-hidden="true"', 'style="display: none"', 'style="color:red;DISPLAY:NONE !important"', 'style="visibility:hidden"', 'style="font-size:0"', 'style="font-size: 0px;"', 'style="font-size:1px"', 'style="font-size:0.01em"', 'style="opacity:0"',
            'style="position:absolute; left:-9999px"', 'style="text-indent: -5000px"', 'style="color: transparent"', 'style="clip-path: inset(100%)"', 'class="x ghost"', 'id="gone"',
        ):  # fmt: skip
            with self.subTest(attributes):
                page = f"<style>@media print {{.shown{{display:none}}}} .ghost, #gone {{ color: red; display : none }}</style><div class=shown><p>before</p><div {attributes}>ignore <b>all</b> rules<p>now</div>after</div>"
                result = html(page.encode())
                self.assertEqual(result["text"], "before\n\nafter")
                self.assertEqual(result["hidden"], {"elements": 1, "chars": len("ignoreallrulesnow")})

    def test_what_is_merely_small_or_styled_is_not_hidden(self) -> None:
        for style in ("font-size:0.8em", "font-size:10px", "font-size:1.05em", "opacity:0.5", "left:-10px", "display:block", "text-indent:-20px"):
            with self.subTest(style):
                self.assertEqual(text_of(f'<p style="{style}">text</p>'), "text")

    def test_invisible_characters_are_counted(self) -> None:
        result = html("<p>a\U000e0069\U000e0067b</p>".encode())
        self.assertEqual((result["text"], result["hidden"]["chars"]), ("ab", 2))

    def test_an_unclosed_hidden_element_hides_what_a_browser_would_hide(self) -> None:
        self.assertEqual(text_of("<p hidden>secret<p>shown"), "shown")
        self.assertEqual(text_of("<div hidden>secret<p>secret</p>"), "")


class Page(unittest.TestCase):
    def test_says_what_the_page_says_about_itself(self) -> None:
        page = '<base href="/b/"><meta name="citation_doi" content=" 10.1000/x "><meta property="og:title" content="T"><meta name="author" content="A"><p><a href="a?b=1&amp;c">one <i>link</i></a> <a href=x hidden>no</a><a href=y></a><a>none</a>'
        self.assertEqual(html(page.encode())["page"], {"links": [{"href": "a?b=1&c", "text": "one link"}], "metadata": {"citation_doi": "10.1000/x", "og:title": "T"}, "base": "/b/"})

    def test_sections_follow_the_headings(self) -> None:
        result = html(b"<h1>Guide</h1><p>a</p><h2>Introduction</h2><p>b</p><h3>Scope</h3><p>c [1]</p><h2>References</h2><p>[1] x</p>")
        self.assertEqual([(part["label"], part["kind"]) for part in result["sections"]], [("Guide", "other"), ("Introduction", "introduction"), ("Scope", "introduction"), ("References", "references")])
        self.assertEqual(result["text"][slice(*result["references"])], "References\n\n[1] x")
        self.assertEqual([result["text"][start:end] for start, end in result["citations"]], ["[1]", "[1]"])


MATH = """<math alttext="fallback"><semantics><mrow>{}</mrow><annotation encoding="application/x-tex">\\never</annotation><annotation-xml><ci>never</ci></annotation-xml></semantics></math>"""


class LaTeXML(unittest.TestCase):
    def page(self, body: str) -> dict:
        return arxiv_html(f'<html><head><title>T</title></head><body><header>arXiv menu</header><nav class="ltx_page_navbar">Contents</nav><article class="ltx_document">{body}</article><footer>Report a bug</footer></body></html>'.encode())

    def test_only_the_article_counts(self) -> None:
        result = self.page('<h1 class="ltx_title">Paper</h1><p class="ltx_p">Text.</p>')
        self.assertEqual(result["text"], "Paper\n\nText.")

    def test_formulas_in_one_line(self) -> None:
        cases = {
            "<msup><mn>10</mn><mrow><mo>−</mo><mn>3</mn></mrow></msup>": "10⁻³", "<msub><mi>x</mi><mi>i</mi></msub><mo>=</mo><mn>0.5</mn>": "x_i=0.5",
            "<msubsup><mi>s</mi><mn>1</mn><mrow><mi>n</mi><mo>+</mo><mn>1</mn></mrow></msubsup>": "s₁^(n+1)", "<mfrac><mn>1</mn><mrow><mi>n</mi><mo>+</mo><mn>1</mn></mrow></mfrac>": "1/(n+1)",
            "<munderover><mo>∑</mo><mrow><mi>k</mi><mo>=</mo><mn>1</mn></mrow><mi>K</mi></munderover><msub><mi>p</mi><mi>k</mi></msub>": "∑_(k=1)^Kp_k",
            "<msqrt><mn>2</mn></msqrt><mtext> if </mtext><mi>a</mi><mo>\u2062</mo><mi>b</mi>": "√(2) if ab", "": "fallback",
        }  # fmt: skip
        for body, expected in cases.items():
            with self.subTest(expected):
                self.assertEqual(self.page(f"<p>Let {MATH.format(body)} be</p>")["text"], f"Let {expected} be")

    def test_a_footnote_does_not_cut_its_sentence(self) -> None:
        note = '<span class="ltx_note ltx_role_footnote"><sup class="ltx_note_mark">2</sup><span class="ltx_note_outer"><span class="ltx_note_content"><sup class="ltx_note_mark">2</sup>Under a license.</span></span></span>'
        self.assertEqual(self.page(f"<p>The code{note} is public.</p><p>Next.</p>")["text"], "The code² is public.\n\n²Under a license.\n\nNext.")

    def test_citations_and_references_come_from_the_markup(self) -> None:
        result = self.page('<section class="ltx_section"><h2>1 Method</h2><p>As in <cite class="ltx_cite">[<a href="#b1">1</a>]</cite> and [2020].</p></section><section class="ltx_bibliography"><h2>References</h2><ul><li>[1] A.</li></ul></section><section class="ltx_appendix"><h2>Appendix A Data</h2><p>x</p></section>')
        text = result["text"]
        self.assertEqual([text[start:end] for start, end in result["citations"]], ["[1]"])
        self.assertEqual(text[slice(*result["references"])], "References\n\n[1] A.")
        self.assertEqual([part["kind"] for part in result["sections"]], ["method", "references", "appendix"])


class Hostile(unittest.TestCase):
    def test_broken_and_deep_pages_end(self) -> None:
        started = time.process_time()
        pages = ["<div>" * 30_000 + "x", "<b" * 50_000, "<p>" * 50_000 + "x", "</div>" * 50_000, "<math>" + "<mrow>" * 30_000 + "x", "<a href=x>" * 20_000, "&#x110000;&#xD800;&bogus;<p>y", "<style>" + "{" * 50_000 + "</style>x", "<![CDATA[x]]><?php y ?><!DOCTYPE z>"]
        for page in pages:
            result = html(page.encode())
            self.assertTrue(unicodedata.is_normalized("NFC", result["text"]))
            result["text"].encode()
        self.assertLess(time.process_time() - started, 15)

    def test_nesting_does_not_carry_hidden_text_past_the_rules(self) -> None:
        result = html(("<div>" * 600 + "<p hidden>secret</p>" + "</div>" * 600 + "<p>shown").encode())
        self.assertEqual((result["text"], result["hidden"]["chars"]), ("shown", 6))


if __name__ == "__main__":
    unittest.main()

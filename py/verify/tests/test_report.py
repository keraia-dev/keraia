# SPDX-License-Identifier: Apache-2.0
"""What every report must be and must say."""

import unittest

import material
from forge import Memory

from keraia_verify import report
from keraia_verify.archive import HEAD, REPORT
from keraia_verify.bundle import Bundle
from keraia_verify.findings import Findings


class ReportTest(unittest.TestCase):
    def setUp(self):
        case = material.draft()
        self.files = case.files()
        self.bundle = Bundle(Memory(self.files), Findings())
        self.bundle.events, self.bundle.head = case.events, case.head()

    def problems(self, before: str = "", after: str = "") -> list:
        text = self.files[REPORT].decode("utf-8")
        self.assertIn(before, text)
        return report.problems(self.bundle, text.replace(before, after, 1).encode("utf-8", "surrogateescape") if before else text.encode("utf-8"))

    def test_a_report_that_does_what_it_must(self):
        self.assertIn(HEAD, self.files)
        self.assertEqual(self.problems(), [])
        for fine in ('<a href="https://doi.org/10.1/x">x</a>', '<a href="#c1">x</a>', '<details open><summary>x</summary></details>', "<style>p { color: red }</style>",
                     '<meta http-equiv="x-dns-prefetch-control" content="off">'):
            self.assertEqual(self.problems("</body>", fine + "</body>"), [], fine)

    def test_what_a_report_may_not_have(self):
        """PY-33"""
        for bad in ("<script>1</script>", "<SCRIPT src=x></SCRIPT>", '<img src="https://x.org/a.png">', '<p onclick="x()">x</p>', '<a href="javascript:x()">x</a>',
                    '<a href=" java&#10;script:x()">x</a>', '<a href="file:///etc/passwd">x</a>', "<iframe></iframe>", "<form></form>", '<link rel="stylesheet" href="https://x.org/a.css">',
                    "<style>@import 'x';</style>", "<style>p { background: url(//x.org) }</style>", '<p style="background:url(x)">x</p>', '<meta http-equiv="refresh" content="0;url=x">',
                    '<meta http-equiv="x-dns-prefetch-control" content="on">',
                    '<base href="https://x.org/">', '<svg><set attributeName="href"></set></svg>', "<p>\u202e</p>", "<?php x ?>", '<object data="x"></object>'):
            self.assertNotEqual(self.problems("</body>", bad + "</body>"), [], bad)

    def test_what_a_report_must_say(self):
        """PY-34"""
        for words in (self.bundle.head["head"]["hash"], self.bundle.head["document"]["hash"], "Draft", "NC-WEB &amp; its", "default-src 'none'", "Retrieval and factuality"):
            self.assertNotEqual(self.problems(words, "x"), [], words)
        self.assertNotEqual(self.problems("Draft", "\udcff"), [])
        self.assertNotEqual(self.problems("<p>NC-TRUTH:", "<!-- <p>NC-TRUTH:"), [])


if __name__ == "__main__":
    unittest.main()

# SPDX-License-Identifier: Apache-2.0
"""The published ledger with its document, and the functions behind labels and samples."""

import unittest

from forge import Memory
from support import vectors

from keraia_verify import statistics
from keraia_verify.archive import blob_path
from keraia_verify.bundle import Bundle
from keraia_verify.claims import ClaimSteps, LabelStep
from keraia_verify.documents import DocumentStep
from keraia_verify.findings import Findings
from keraia_verify.labels import REQUIRED, label, premises


class DocumentTest(unittest.TestCase):
    def test_the_published_document(self):
        """PY-19: every claim, check, label and built file of the published ledger, byte for byte."""
        data, findings = vectors("document"), Findings()
        built = data["events"][-1]
        bundle = Bundle(Memory({blob_path(name): text.encode("utf-8") for name, text in data["blobs"].items()}), findings)
        bundle.events, bundle.head = data["events"], {"profile": "draft", "document": {"branch": built["data"]["branch"], "id": built["doc"]}}
        for name, step in (("claims", ClaimSteps), ("labels", LabelStep), ("document", DocumentStep)):
            step(bundle, lambda code, effect=None, name=name, **where: findings.add(name, code, effect, **where)).run()
        self.assertEqual([finding.shown() for finding in findings.all], [])
        self.assertEqual((sum(event["type"] == "check.recorded" for event in data["events"]) > 100, len(built["data"]["files"])), (True, 8))


class LabelTest(unittest.TestCase):
    data = vectors("labels")

    def test_required_checks(self):
        self.assertEqual({kind: list(codes) for kind, codes in REQUIRED.items()}, self.data["requiredChecks"])

    def test_labels(self):
        """PY-22"""
        for case in self.data["cases"]:
            found = label(case["input"])
            shown = {"label": found.label, "by": found.by, "reason": found.reason, "missing": list(found.missing)}
            self.assertEqual({name: value for name, value in shown.items() if value}, case["output"], case["input"])

    def test_premises(self):
        for case in self.data["premises"]:
            verdict, reason = premises(case["premises"])
            self.assertEqual({"verdict": verdict} | ({"reason": reason} if reason else {}), case["outcome"])


class StatisticsTest(unittest.TestCase):
    data = vectors("statistics")

    def test_draws(self):
        """PY-23"""
        for case in self.data["draws"]:
            first = (case["first"]["claims"], case["first"]["population"]) if "first" in case else None
            size = statistics.size_of(len(case["population"]), case["sample"], first)
            self.assertEqual((statistics.seed_of(case["audit"], case["ir"]), size), (case["seed"], case["size"]))
            self.assertEqual(statistics.draw(case["seed"], case["population"], size), case["claims"])

    def test_bounds(self):
        for seen, total, bound, low, high in self.data["bounds"]:
            self.assertEqual((statistics.residual(seen, total), statistics.interval(seen, total)), (bound, (low, high)), (seen, total))


if __name__ == "__main__":
    unittest.main()

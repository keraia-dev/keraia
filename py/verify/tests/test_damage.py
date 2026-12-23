# SPDX-License-Identifier: Apache-2.0
"""The corpus of damaged bundles, and the correct ones that it begins with."""

import json
import tempfile
import unittest
from pathlib import Path

import damage
import material
from support import CONFORMANCE

from keraia_verify.verify import Refusal, verify

CASES = json.loads((CONFORMANCE / "damage.json").read_text(encoding="utf-8"))["cases"]
OWN = ("report", "other_renderer", "opens")


def outcome(bundle, folder: str) -> tuple:
    """The exit code and the findings, without the one that this verifier has about every report."""
    path = bundle
    if isinstance(bundle, bytes):
        path = str(Path(folder) / "bundle.zip")
        Path(path).write_bytes(bundle)
    try:
        verdict = verify(path)
    except Refusal as refusal:
        return 3, [refusal.code]
    findings = verdict.findings.all
    left = [finding for finding in findings if (finding.step, finding.code, finding.effect) != OWN]
    return (0 if verdict.exit == 2 and not any(finding.effect == "opens" for finding in left) else verdict.exit), left


def problems(case: dict, profile: str) -> list:
    """What is wrong with the answers to a damage."""
    found, wanted = [], case["expect"]
    with tempfile.TemporaryDirectory() as folder:
        for number, bundle in enumerate(damage.DAMAGE[case["id"]](profile, folder)):
            code, findings = outcome(bundle, folder)
            said = findings if code == 3 else [(finding.step, finding.code) for finding in findings]
            if code != wanted["exit"] or ("code" in wanted and (wanted["step"], wanted["code"]) not in said):
                found.append(f"{case['id']} {profile} {number}: {code} {[str(finding.shown())[:260] for finding in sorted(findings, key=lambda finding: finding.effect)][:5] if code != 3 else findings}, not {wanted}")
    return found


class DamageTest(unittest.TestCase):
    def test_correct_bundles(self):
        """PY-20: a correct bundle of every profile breaks nothing, and only the report stays open."""
        with tempfile.TemporaryDirectory() as folder:
            for profile, make in material.CASES.items():
                with self.subTest(profile):
                    code, findings = outcome(make().pack(), folder)
                    self.assertEqual((code, [finding.shown() for finding in findings if finding.effect != "tells"]), (0, []))

    def test_every_case_is_done(self):
        """PY-21: every case of the corpus is done to a bundle of every profile it names, and has its exit code and its finding."""
        self.assertEqual(set(damage.DAMAGE), {case["id"] for case in CASES})
        for case in CASES:
            for profile in case["profiles"]:
                with self.subTest(case["id"], profile=profile):
                    self.assertEqual(problems(case, profile), [])


if __name__ == "__main__":
    unittest.main()

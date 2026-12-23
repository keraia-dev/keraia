# SPDX-License-Identifier: Apache-2.0
"""Canonical JSON, schemas, characters and places against the published vectors."""

import json
import unittest

from support import ROOT, vectors

from keraia_verify import jcs, schema, uni
from keraia_verify.data import event_types


class JcsTest(unittest.TestCase):
    def test_the_vectors(self):
        """PY-03"""
        for case in vectors("jcs")["cases"]:
            data = case["json"].encode("utf-8", "surrogatepass")
            with self.subTest(case["json"][:80]):
                if not case["isCanonical"]:
                    with self.assertRaises((jcs.NotJson, jcs.NotCanonical, jcs.TooDeep)):
                        jcs.parse_canonical(data)
                if case["jcs"] is not None:
                    value = jcs.parse_canonical(case["jcs"].encode("utf-8"))
                    self.assertEqual(jcs.dumps(value), case["jcs"])
                    self.assertEqual(jcs.digest(value), case["sha256"])

    def test_depth_is_found_before_anything_is_parsed(self):
        with self.assertRaises(jcs.TooDeep):
            jcs.parse_canonical(b"[" * 100_000)
        jcs.parse_canonical(b"[" * 100 + b"]" * 100)
        with self.assertRaises(jcs.TooDeep):
            jcs.parse_canonical(b"[" * 101 + b"]" * 101)
        jcs.check_depth(json.dumps(["[" * 200, '\\"' + "{" * 200]).encode())


class SchemaTest(unittest.TestCase):
    def test_every_schema_is_understood_and_the_ledger_of_the_vectors_fits(self):
        """PY-04"""
        for path in sorted((ROOT / "schema").glob("*/*.json")):
            self.assertIsNotNone(schema.validator(path.parent.name, path.stem), path)
        for event in vectors("document")["events"]:
            self.assertIn(event["type"], event_types())
            self.assertTrue(schema.valid("events", event["type"], event), event["seq"])
            self.assertFalse(schema.valid("events", event["type"], event | {"note": "x"}), event["seq"])

    def test_true_is_no_number_and_unknown_keywords_are_refused(self):
        self.assertFalse(schema.compiled({"const": 1, "type": "number"})(True))
        self.assertFalse(schema.compiled({"type": "integer"})(False))
        with self.assertRaises(ValueError):
            schema.compiled({"type": "string", "format": "uri"})


class CharacterTest(unittest.TestCase):
    def test_whitespace_and_form(self):
        """PY-05"""
        for case in vectors("places")["whitespaceAndForm"]:
            with self.subTest(case):
                self.assertEqual(uni.tidy(case["input"]), case["tidy"])


if __name__ == "__main__":
    unittest.main()

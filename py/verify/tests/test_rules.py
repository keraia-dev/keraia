# SPDX-License-Identifier: Apache-2.0
"""Whole sentences and the origin of numbers against the published vectors, and rules that neither vectors nor corpus have a case for."""

import struct
import unittest
from types import SimpleNamespace

from damage import base, sealed
from forge import Memory
from support import vectors
from test_findings import found

from keraia_verify import jcs, lint, redaction, sentences
from keraia_verify.archive import blob_path
from keraia_verify.bundle import Bundle
from keraia_verify.claims import ClaimSteps
from keraia_verify.contents import check_blobs
from keraia_verify.findings import Findings
from keraia_verify.uni import SPACES


class SentencesTest(unittest.TestCase):
    data = vectors("sentences")

    def test_whole_sentences(self):
        """PY-36"""
        for case in self.data["cases"]:
            text, sides = case["text"], sentences.Sentences(case["text"], case["structure"])
            whole = [[start, end] for start in range(len(text)) for end in range(start + 1, len(text) + 1)
                     if text[start] not in SPACES and text[end - 1] not in SPACES and sides.whole(start, end)]
            self.assertEqual(whole, case["whole"], text)

    def test_how_many_and_what_points_back(self):
        for case in self.data["count"]:
            self.assertEqual(sentences.count(case["text"]), case["sentences"], case["text"])
        for case in self.data["back"]:
            self.assertEqual(sentences.points_back(case["quote"]), case["back"], case["quote"])

    def test_citations_in_a_sentence_of_the_author(self):
        for case in vectors("linters")["authorial"]:
            self.assertEqual([list(entry) for entry in lint.citations(case["text"], vectors("linters")["authors"], authorial=True)], case["found"], case["text"])


class OriginsTest(unittest.TestCase):
    def results(self, change=lambda events: None) -> list:
        data, findings = vectors("origins"), Findings()
        change(data["events"])
        bundle = Bundle(Memory({}), findings)
        bundle.blobs.copies = {name: b"0" * 16 + text.encode() for name, text in data["blobs"].items()}
        built = data["events"][-1]
        bundle.events, bundle.head = data["events"], {"profile": "draft", "document": {"branch": built["data"].get("branch"), "id": built["doc"]}}
        ClaimSteps(bundle, lambda code, effect=None, **where: findings.add("claims", code, effect, **where)).run()
        return [(finding.code, finding.seq) for finding in findings.all]

    def test_where_a_number_comes_from(self):
        """PY-37"""
        self.assertEqual(self.results(), [])

    def test_another_origin_is_noticed(self):
        def change(events):
            event = next(event for event in events if event["type"] == "check.recorded" and event["data"]["code"] == "D-NUM-RUN")
            event["data"]["reason"] = "number_in_run" if event["data"].get("reason") == "number_typed" else "number_typed"
        self.assertEqual([code for code, _ in self.results(change)], ["check_differs"])


class RuleTest(unittest.TestCase):
    def test_a_local_header_that_is_none(self):
        """PY-38"""
        whole = bytearray(base("check-bib").pack())
        self.assertEqual(whole[:4], b"PK\x03\x04")
        whole[:4] = struct.pack("<I", 0)
        self.assertEqual({entry[:2] for entry in found(bytes(whole))}, {("container", "not_canonical")})

    def test_a_blob_shorter_than_its_salt(self):
        """PY-39"""
        for size, codes in ((15, ["wrong_blob"]), (16, [])):
            data = b"x" * size
            ref = {"class": "chat", "sha256": jcs.sha256(data)}
            bundle = Bundle(Memory({blob_path(ref["sha256"]): data, "data/excluded.jsonl": b""}), Findings())
            bundle.events, bundle.head = [{"seq": 0, "type": "input.received", "data": {"text": ref}}], {"included": {"chat": True}}
            wrong = []
            check_blobs(bundle, lambda code, **where: wrong.append(code))
            self.assertEqual(wrong, codes)

    def test_a_question_to_a_colleague_names_its_conversation(self):
        """PY-40"""
        def codes(*events, tool="ask_colleague", asked_for=("T",), here=True) -> list:
            full = [{"seq": seq, "type": kind, "hash": str(seq), "session": session, "data": data} for seq, (kind, session, data) in enumerate((
                ("model.requested", "S", {"call": "C"}), ("tool.called", "S", {"tool": tool, "invocation": "I", "call": "C"}), *events))]
            wrong = []
            history = SimpleNamespace(asked=frozenset(asked_for), of=lambda kind: [event for event in full if here and event["type"] == kind and event["session"] == "S"])
            bundle = SimpleNamespace(events=full, full=full, profile="review", head={"document": {"branch": "S"}}, history=lambda branch: history)
            # The other references of these events lead nowhere, and are not the matter here.
            redaction._check_references(bundle, lambda code, **where: wrong.append(code) if "conversation" in where["detail"] else None)
            return wrong
        done, asked = ("tool.completed", "S", {"invocation": "I"}), ("input.received", "T", {"asked": "I", "text": {}})
        answer, silence, other = ("model.responded", "T", {"call": "C"}), ("session.paused", "T", {}), ("session.paused", "U", {})
        self.assertEqual(codes(asked, answer, done), [])
        self.assertEqual(codes(asked, silence, done), [])
        # The question without anybody who answered it, an answer of somebody else, and one that came too late.
        for events in ((done,), (asked, done), (asked, other, done), (silence, asked, done), (asked, done, silence)):
            self.assertEqual(codes(*events), ["refers_to_hidden"], events)
        self.assertEqual(codes(asked, answer, done, asked_for=()), ["refers_to_hidden"])
        self.assertEqual(codes(), [])
        self.assertEqual(codes(done, here=False), [])
        self.assertEqual(codes(done, tool="search"), [])

    def test_the_checks_of_an_entry_in_any_order(self):
        """PY-41"""
        case = base("check-bib")
        places = [at for at, event in enumerate(case.events) if event["type"] == "check.recorded"]
        moved = sorted((case.events[at] for at in places), key=lambda event: event["data"]["code"] == "D-ID")
        self.assertNotEqual(moved, [case.events[at] for at in places])
        for at, event in zip(places, moved):
            case.events[at] = event
        self.assertEqual([entry for entry in found(sealed(case)) if entry[1] != "other_renderer"], [])


if __name__ == "__main__":
    unittest.main()

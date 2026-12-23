# SPDX-License-Identifier: Apache-2.0
"""Findings that the damage corpus has no case for, each with its own words."""

import copy
import json
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import damage
import material
from damage import base, checks, closed, derived, manifests, of_claim, of_head, of_lines, pack, redone, sealed
from forge import Memory, Redo, fresh, ulid

from keraia_verify import archive, chain, jcs
from keraia_verify.registries import Registries
from keraia_verify.verify import Refusal, verify

DENSE = damage.DENSE


def found(bundle) -> list:
    """(step, code, detail) of all findings."""
    with tempfile.TemporaryDirectory() as folder:
        path = Path(folder) / "bundle.zip"
        path.write_bytes(bundle)
        return [(finding.step, finding.code, finding.detail) for finding in verify(str(path)).findings.all]


class FindingTest(unittest.TestCase):
    def assert_found(self, bundle, step: str, code: str, detail: str | None = None):
        self.assertIn((step, code, detail), found(bundle))

    # ---- archive and bag

    def test_limits(self):
        """PY-35"""
        whole = base("check-bib").pack()
        for name, value, detail in (("MOST_BYTES", 1000, "the archive is larger than the format allows"), ("MOST_FILES", 5, "more files than the format allows"),
                                    ("MOST_LEDGER", 1000, "larger than 1 GiB"), ("MOST_LINES", 3, "more than 2,000,000 lines"), ("MOST_REPORT", 10, "larger than 256 MiB")):
            with self.subTest(name), mock.patch.object(archive, name, value):
                self.assert_found(whole, "container", "limit_exceeded", detail)
        with tempfile.TemporaryDirectory() as folder, mock.patch.object(archive, "MOST_FILES", 5):
            top, wrong = damage.unpack(base("check-bib").files(), folder), []
            archive.open_bundle(top, lambda code, path, detail: wrong.append(code))
            self.assertIn("limit_exceeded", wrong)

    def test_a_limit_that_is_met_behind_the_chain(self):
        files = base("draft").files()
        name = json.loads(files[archive.HEAD])["document"]["hash"]
        files[archive.blob_path(name)] = b"[" * 200
        with mock.patch("keraia_verify.contents.check_blobs", side_effect=archive.LimitExceeded("data/x", "too large")):
            answer = found(base("draft").pack())
        self.assertEqual(answer, [("container", "limit_exceeded", "too large")])

    def test_a_file_that_gets_shorter(self):
        class Shrinking(Memory):
            def chunks(self, name):
                raise archive.Stop("the end")
        wrong = []
        archive.check_limits(Shrinking({archive.HEAD: b"{}"}), lambda code, path, detail: wrong.append((code, detail)))
        self.assertEqual(wrong, [("not_an_archive", "it ends too early")])

    def test_names(self):
        files = base("draft").files()
        self.assert_found(archive.write_archive("Test_", files), "container", "unsafe_name", "the name of the top folder")
        files["bagit.txt"] = files["bagit.txt"].replace(b"1.0", b"0.97")
        damage._tags(files)
        self.assert_found(pack(files), "manifest", "bad_tag_file")

    # ---- chain

    def test_lines(self):
        self.assert_found(manifests(base("draft"), of_lines(lambda lines: lines.insert(2, b"[]"))), "chain", "bad_line", "no object")

    def test_documents(self):
        case = base("draft")
        stub = next(event for event in case.events if not chain.is_full(event))
        stub["doc"] = None
        self.assert_found(sealed(case), "chain", "schema", "session.started")
        case = base("draft")
        case.add("search.performed", copy.deepcopy(case.find("search.performed")["data"]) | {"trace": ulid()}, at=5, session=ulid())
        self.assert_found(sealed(case), "chain", "wrong_document", "the first event of a session names no document")

    def test_head(self):
        case = base("draft")
        self.assert_found(manifests(case, lambda files: files.update({archive.HEAD: files[archive.HEAD] + b"\n"})), "chain", "wrong_head", "written in another form")
        self.assert_found(derived(case, of_head(lambda said: said.update(more=1))), "chain", "wrong_head", "not of the published form")

    # ---- redaction

    def test_references(self):
        case = base("draft")
        decided = case.find("human.decided")
        decided["data"]["on"] = lost = fresh()
        self.assert_found(sealed(case), "redaction", "refers_to_nothing", f"event {lost}")
        case = base("draft")
        case.find("handle.issued", handle="c:22222")["data"]["target"]["claim"] = other = ulid()
        self.assert_found(sealed(case), "redaction", "refers_to_hidden", f"claim {other}")
        case = damage.alone("draft")
        case.find("handle.issued", handle="c:22222")["data"]["target"]["claim"] = other
        self.assert_found(sealed(case), "redaction", "refers_to_nothing", f"claim {other}")

    def test_what_is_told(self):
        self.assert_found(base("draft").pack(), "redaction", "hidden_events", "6")
        case = base("check-bib")
        case.add("ledger.lock_recovered", {"pid": 1}, doc=None)
        self.assert_found(sealed(case), "completeness", "events_after_end")
        self.assert_found(damage.alone("draft").pack(), "completeness", "no_closing_event")

    # ---- blobs

    def test_exclusions(self):
        def lines(change):
            def on(files):
                files[archive.EXCLUDED] = change(files[archive.EXCLUDED].splitlines(True))
            return on

        def other(said):
            return jcs.encode(json.loads(said) | {"reason": "not_selected"}) + b"\n"
        case = closed("draft")
        self.assert_found(derived(case, lines(lambda said: b"".join(reversed(said)))), "blobs", "wrong_exclusion", "another order or form")
        self.assert_found(derived(case, lines(lambda said: b"".join(map(other, said)))), "blobs", "wrong_exclusion", "another reference or reason")
        self.assert_found(derived(case, lines(lambda said: b"".join(said) + b"{}\n")), "blobs", "wrong_exclusion", f"line {len(case.files()[archive.EXCLUDED].splitlines()) + 1}")
        ref = {"sha256": jcs.sha256(b"x"), "class": "public"}
        self.assert_found(derived(case, lines(lambda said: b"".join(said) + jcs.encode({"blob": ref, "reason": "not_selected"}) + b"\n")), "blobs", "wrong_exclusion", "nothing names it")
        self.assert_found(derived(base("draft"), damage._leave_out(damage._public(base("draft").files())[0], "not_selected")), "blobs", "wrong_exclusion", "it has to be there")

        def twice(files):
            ref, path = damage._public(files)
            data = files[path]
            damage._leave_out(ref, "not_selected")(files)
            files[path] = data
        self.assert_found(derived(base("draft"), twice), "blobs", "wrong_exclusion", "it is there and excluded")

    def test_a_missing_blob_is_told_once(self):
        answer = found(manifests(base("draft"), lambda files: files.pop(damage._public(files)[1])))
        self.assertEqual([code for step, code, _ in answer if step == "blobs"], ["blob_missing"])

    # ---- claims and labels

    def test_texts_that_are_not_there(self):
        case = closed("draft")
        answer = found(case.pack())
        self.assertEqual({detail for step, code, detail in answer if (step, code) == ("claims", "text_missing")}, {None, "D-ANCHOR"})
        self.assertIn(("document", "text_missing", None), answer)
        event = case.find("fragments.segmented", 1)
        event["data"]["fragments"].append(dict(event["data"]["fragments"][0], id=ulid()))
        self.assert_found(redone(case, event), "claims", "fragments_differ", "they contradict each other or the access")

    def test_every_missing_text_is_named(self):
        case = closed("draft")
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "bundle.zip"
            path.write_bytes(case.pack())
            told = [finding for finding in verify(str(path)).findings.all if (finding.step, finding.code) == ("claims", "text_missing")]
        about = {(finding.source, bool(finding.claim), finding.detail) for finding in told}
        self.assertEqual(about, {("doi:10.1000/closed", False, None), (None, True, None), (None, True, "D-ANCHOR")})

    def test_versions_and_algorithms(self):
        case = going_on()
        claim = of_claim(case, "We think that")["data"]["claim"]
        revised = material.revise(case, claim, "We think that this matters, 100% and more.", case.events.index(case.find("document.built")))
        for event in (revised, *checks(case)):
            about = event["data"] if event is revised else event["data"]["target"]
            if about.get("claim") == claim and about["version"] == 2:
                about["version"] = 3
        self.assert_found(sealed(case), "claims", "content_differs", "no version that follows the ones before it")
        case = base("draft")
        case.find("fragments.segmented")["data"]["segmenter"] = "segment@2"
        self.assert_found(sealed(case), "claims", "other_algorithm", "segment@2")
        case = base("draft")
        case.find("document.built")["data"]["algorithms"]["label"] = "label@2"
        answer = found(sealed(case))
        self.assertIn(("labels", "other_algorithm", "label@2"), answer)
        self.assertEqual({step for step, code, _ in answer if code.endswith("differs")}, set())
        for name in ("D-KIND", "D-ID"):
            case = base("draft")
            next(event for event in checks(case) if event["data"]["code"] == name)["data"]["algorithm"] = f"{name}@2"
            self.assert_found(sealed(case), "claims" if name == "D-KIND" else "registries", "other_algorithm", f"{name}@2")

    def test_labels(self):
        case = base("draft")
        case.find("document.built")["data"]["labels"].reverse()
        self.assert_found(sealed(case), "labels", "label_differs", "in another order")
        case = base("draft")
        case.find("document.built")["data"]["labels"].append({"claim": ulid(), "version": 1, "label": "authorial", "flags": []})
        self.assert_found(sealed(case), "labels", "label_differs", "it is not in the document")

    # ---- the document

    def test_builds(self):
        def built(change):
            case = base("draft")
            change(case, case.find("document.built")["data"])
            return sealed(case)
        self.assert_found(built(lambda case, about: about["files"].pop()), "document", "build_differs", "missing")
        self.assert_found(built(lambda case, about: about["files"].append({"path": "x.tex", "content": case.blob("x")})), "document", "build_differs", "no file of this builder")
        self.assert_found(built(lambda case, about: about.update(report=case.blob({"schema": "x"}))), "document", "build_differs", "the build report")
        case = going_on()
        case.events.remove(case.find("bibkey.assigned"))
        self.assert_found(sealed(case), "document", "build_differs", "a cited work has no key of its own")
        case = base("draft")
        policy = copy.deepcopy(case.find("policy.recorded"))
        policy["hash"], policy["id"] = fresh(), ulid()
        policy["data"]["policy"]["human"]["sample_size"] += 1
        policy["data"]["hash"] = jcs.digest(policy["data"]["policy"])
        case.events.insert(3, policy)
        case.find("document.built")["data"]["policy"] = policy["data"]["hash"]
        self.assert_found(sealed(case), "document", "build_differs", "policy")

    def test_a_file_that_is_a_little_different_with_its_size(self):
        """The report of the build has the sizes of the files, so a file of the same size shows whether the files themselves are compared."""
        case = base("draft")
        about = case.find("document.built")["data"]
        file = next(file for file in about["files"] if file["path"] == "sections/results.tex")
        file["content"] = file["content"] | {"sha256": case.blob(case.blobs[file["content"]["sha256"]].replace(b"better", b"butter"))["sha256"]}
        recorded = json.loads(case.blobs[about["report"]["sha256"]])
        next(entry for entry in recorded["files"] if entry["path"] == file["path"])["sha256"] = file["content"]["sha256"]
        about["report"] = case.blob(recorded)
        self.assertEqual([(step, code) for step, code, _ in found(sealed(case)) if step == "document"], [("document", "build_differs")])

    def test_labels_that_changed_behind_the_last_build(self):
        case = base("draft")
        claim = of_claim(case, "vanishes at scale")
        case.events.pop()
        material.decide(case, "accept_unverified", claim["data"]["claim"], session=claim["session"])
        self.assert_found(sealed(case), "document", "document_differs", "labels have changed behind its last build")

    # ---- registries

    def test_checks_that_have_no_rule(self):
        case = base("draft")
        event = next(event for event in checks(case) if event["data"]["code"] == "D-ID")
        responses = event["data"]["responses"]
        event["data"]["responses"] = responses[:1]
        self.assertTrue(any(code == "check_differs" and "an open question" in str(detail) for _, code, detail in found(sealed(case))))
        event["data"]["responses"] = [*responses, copy.deepcopy(responses[0])]
        event["data"]["responses"][-1]["fetch"]["url"] += "?x"
        self.assert_found(sealed(case), "registries", "check_differs", "D-ID: an answer to no question of this format")
        event["data"] |= {"responses": responses, "target": {"file": jcs.sha256(b"x")}}
        self.assert_found(sealed(case), "registries", "check_differs", "D-ID: this check has no such target")

    # ---- the release

    def test_a_release_without_a_gate(self):
        case = material.release()
        case.events.remove(case.find("release.gated"))
        self.assert_found(sealed(case), "release", "gate_not_ready", "there is no gate before the signature")

    def test_what_a_person_accepted(self):
        """PY-36"""
        def ready(ack=None, change=lambda case: None) -> list:
            case = material.raw_release()
            damage.weaken(case, 4)
            if ack:
                damage.acknowledge(case, **ack)
            material.finish(case)
            change(case)
            return [(code, detail) for step, code, detail in found(sealed(case)) if step == "release"]
        case = material.raw_release()
        damage.weaken(case, 4)
        counts = [event["data"]["probes"] for event in Redo(case).run().events if event["type"] == "audit.completed" and "data" in event]
        rate = {name: sum(count[name] for count in counts) for name in ("caught", "total")}
        self.assertEqual(ready(), [("weak_auditor", f"{rate['caught']} of {rate['total']}")])
        self.assertEqual(ready({"code": "weak_auditor", "probes": rate}), [])
        self.assertEqual(ready({"code": "weak_auditor", "probes": rate}, lambda case: case.find("release.signed")["data"]["statement"].update(acknowledged=[])),
                         [("statement_differs", "acknowledged")])
        self.assertEqual(ready({"code": "weak_auditor", "probes": rate}, lambda case: case.find("human.decided", decision="acknowledge").update(actor=dict(material.AUDITOR)))[0][0],
                         "weak_auditor")

    def test_an_old_look_at_retractions_that_a_person_accepted(self):
        """Nobody was asked within a day, and that cannot be accepted. What was asked and had no answer can."""
        def codes(case) -> list:
            return [code for step, code, _ in found(material.finish(case).pack()) if step == "release"]

        def old(**obligation):
            case = material.raw_release()
            for event in case.events[case.events.index(case.find("release.started")):]:
                event["ts"] = damage.later(event["ts"], days=2)
            for source in material.TITLES:
                damage.acknowledge(case, code="retraction_unchecked", source=source, **obligation)
            return codes(case)
        # Nothing may be drawn before that is settled, so the draw is wrong as well.
        self.assertEqual(old(), ["retraction_unchecked"] * 2 + ["sample_differs"])
        self.assertEqual(old(check="D-RETRACT"), ["acknowledgement_not_valid"] * 2 + ["sample_differs"])

        def silent(reason: str):
            case = material.raw_release().seal()
            material.looks(case, DENSE, "silent")
            damage.acknowledge(case, code="retraction_unchecked", source=DENSE, check="D-RETRACT", reason=reason)
            return {"retraction_unchecked", "acknowledgement_not_valid"} & set(codes(case))
        self.assertEqual(silent("timeout"), set())
        self.assertEqual(silent("offline"), {"acknowledgement_not_valid"})

    def test_a_look_at_retractions_counts_for_the_names_of_that_time(self):
        """A notice may stand under the ID of the preprint alone, so a name that comes later has to be asked about, too."""
        def codes(change) -> list:
            case = material.raw_release()
            start = case.find("release.started")
            change(case, case.events.index(start), start["ts"])
            return [code for step, code, _ in found(material.finish(case).pack()) if step == "release"]

        def register(*more):
            def change(case, at: int, ts: str) -> None:
                about = case.find("source.registered", source=DENSE)["data"]
                case.add("source.registered", about | {"aliases": [*about["aliases"], *more]}, at=at, doc=None, ts=ts)
            return change

        def merge(case, at: int, ts: str) -> None:
            case.add("source.merged", {"from": "doi:10.1000/closed", "into": DENSE, "reason": "duplicate", "responses": []}, at=at, doc=None, ts=ts)
        self.assertEqual(codes(register()), [])
        self.assertIn("retraction_unchecked", codes(register("arxiv:1901.00001")))
        self.assertIn("retraction_unchecked", codes(merge))

    def test_a_file_that_nobody_could_identify(self):
        """No registry says anything about what is in it, so it neither passes nor fails."""
        def codes(code: str, **said) -> list:
            undecided = {"verdict": "inconclusive", "reason": "offline"}
            case, source = material.raw_release(), "file:sha256:" + "7" * 64
            work = case.find("source.registered", source=DENSE)
            at = case.events.index(work) + 1
            case.add("source.registered", work["data"] | {"source": source, "aliases": [], "cslOrigin": "user-provided", "via": "library", "responses": []}, at=at, doc=None)
            case.add("check.recorded", {"check": ulid(), "target": {"source": source}, "code": code, "algorithm": f"{code}@1", "inputs": [], "flags": [], "responses": []} | undecided, at=at + 1, doc=None)
            material.finish(case)
            about = case.find("check.recorded", target={"source": source})["data"]
            del about["reason"]
            about.update(said)
            return [name for step, name, _ in found(sealed(case)) if step == "registries"]
        for code in ("D-ID", "D-RETRACT"):
            for reason in ("offline", "ambiguous_match"):
                self.assertEqual(codes(code, verdict="inconclusive", reason=reason), [])
            self.assertEqual(codes(code, verdict="pass"), ["check_differs"])
            self.assertEqual(codes(code, verdict="fail", reason="not_found"), ["check_differs"])

    def test_the_name_of_a_file_is_no_title(self):
        """It stands where nobody knows the title, so a text without it need not be another work."""
        def said(title: str) -> str:
            case = material.raw_release()
            about = case.find("source.registered", source=DENSE)["data"]
            about["csl"] = case.blob(json.loads(case.blobs[about["csl"]["sha256"]]) | {"title": title})
            target = next(event["data"]["target"] for event in checks(case) if event["data"]["code"] == "D-SNAPSHOT-ID" and event["data"]["target"]["source"] == DENSE)
            read = case.find("snapshot.extracted", snapshot=target["snapshot"])["data"]
            read["text"], read["structure"] = case.blob("Nothing here is what the entry says. " * 400), case.blob(json.loads(case.blobs[read["structure"]["sha256"]]) | {"pages": []})
            registries = Registries(Redo(case).bundle(), lambda *_, **__: None)
            registries.run()
            return registries._snapshot(target)[0]
        self.assertEqual([said(title) for title in ("Quite another work about the weather in May", "Weather_2020.PDF")], ["fail", "inconclusive"])

    def test_a_concern_that_a_person_accepted(self):
        case = material.raw_release().seal()
        material.looks(case, DENSE, "concern")
        for words in ("dense retriever outperforms", "Dense retrieval gains", "retrieval with GPT-4 gains", "It never fails", "is better"):
            for claim in {event["data"]["claim"] for event in case.events if event["type"] == "claim.asserted" and words in event.get("data", {}).get("cm", "")}:
                damage.acknowledge(case, code="flag_unresolved", claim={"claim": claim, "version": 1}, flag="concern")
        self.assertEqual([code for step, code, _ in found(material.finish(case).pack()) if step == "release"], [])

    def test_a_silent_registry_in_a_release(self):
        case = material.raw_release().seal()
        material.looks(case, DENSE, "silent")
        codes = {code for step, code, _ in found(material.finish(case).pack()) if step == "release"}
        self.assertLessEqual({"flag_unresolved", "retraction_unchecked", "unresolved_claim"}, codes)

    def test_later_draws(self):
        """PY-37: a second draw has the claims that the first one had not, in the size of its share."""
        case = material.raw_release()
        at = case.events.index(case.find("release.sampled"))
        material.state(case, "It came later [[e:73w4h]].", "c:44444", 9, at=at + 1)
        claim = of_claim(case, "It came later")["data"]["claim"]
        model = next(event for event in case.events if event["type"] == "audit.started" and event["data"]["claims"][0]["claim"] == of_claim(case, "is better")["data"]["claim"])
        begin = case.events.index(model)
        end = next(at for at in range(begin, len(case.events)) if case.events[at]["type"] == "audit.completed") + 1
        place = case.events.index(material.group(case, claim)[-1]) + 1
        audit = material.again(case, case.events[begin:end], {of_claim(case, "is better")["data"]["claim"]: claim}, place)
        second = copy.deepcopy(case.find("release.sampled")) | {"id": ulid(), "hash": fresh()}
        case.events.insert(case.events.index(audit[-1]) + 1, second)
        material.commands(case)
        Redo(case).run()
        self.assertEqual([ref["claim"] for ref in second["data"]["population"]], [claim])
        material.decide(case, "sign", second["data"]["claims"][0]["claim"], at=case.events.index(second) + 1, session=second["session"])
        # Whoever signed the title of the section signed it before this claim came.
        heading = case.find("claim.asserted", slot="heading", section=of_claim(case, "It came later")["data"]["section"])["data"]["claim"]
        material.decide(case, "sign", heading, at=case.events.index(second) + 1, session=second["session"])
        first = case.find("release.sampled")
        for ref in first["data"]["claims"]:
            material.decide(case, "sign", ref["claim"], at=case.events.index(first) + 1, session=second["session"])
        self.assertEqual([code for step, code, _ in found(redone_release(case)) if step == "release"], [])
        case.events.remove(second)
        damage._undecided(case, claim)
        self.assertIn("sample_differs", [code for step, code, _ in found(Redo(case).run().pack()) if step == "release"])


def going_on():
    """A draft whose session has not ended, so that no counts have to be right."""
    case = base("draft")
    case.events.pop()
    return case


def redone_release(case) -> bytes:
    return Redo(case).run().pack()


class RefusalTest(unittest.TestCase):
    def test_what_is_no_bundle(self):
        with tempfile.TemporaryDirectory() as folder:
            empty = Path(folder) / "empty.zip"
            empty.write_bytes(b"")
            self.assertEqual([finding.code for finding in verify(str(empty)).findings.all], ["not_an_archive"])
            with self.assertRaises(Refusal) as refused:
                verify(str(Path(folder) / "nothing"))
            self.assertEqual(refused.exception.code, "unreadable")


if __name__ == "__main__":
    unittest.main()

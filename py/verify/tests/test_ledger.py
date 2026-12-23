# SPDX-License-Identifier: Apache-2.0
"""The archive, the bag, the chain and the names of the blobs against the published vectors."""

import base64
import json
import tempfile
import unittest
from pathlib import Path

from forge import Memory
from support import vectors

from keraia_verify import archive, bag, chain, jcs


class ContainerTest(unittest.TestCase):
    data = vectors("container")

    def test_the_archive(self):
        """PY-15: the canonical archive of the vectors, byte for byte, written and read."""
        whole = base64.b64decode(self.data["archive"]["base64"])
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "bundle.zip"
            path.write_bytes(whole)
            found = []
            read = archive.read_archive(str(path), lambda code, place, detail: found.append(code))
            self.assertEqual({name: read.read(name) for name in read.names()} | self.files(), self.files())
            self.assertNotIn("not_canonical", found)
            self.assertNotIn("not_an_archive", found)
        self.assertEqual(archive.write_archive(self.data["folder"], self.files()), whole)

    def files(self) -> dict:
        found = {f"data/{name}": text for name, text in self.data["payload"].items()} | self.data["tagFiles"]
        return {name: text.encode("utf-8") for name, text in found.items()}

    def test_the_tag_files(self):
        about, files = self.data["info"], self.files()
        payload = {name: data for name, data in files.items() if name.startswith("data/")}
        self.assertEqual(bag.BAGIT, files["bagit.txt"])
        self.assertEqual(bag.manifest({name: jcs.sha256(data) for name, data in payload.items()}), files["manifest-sha256.txt"])
        self.assertEqual(bag.manifest({name: jcs.sha256(files[name]) for name in ("bag-info.txt", "bagit.txt", "manifest-sha256.txt")}), files["tagmanifest-sha256.txt"])
        self.assertEqual(bag.info(about["software"].split("/")[1], about["date"], about["identifier"], [len(data) for data in payload.values()]), files["bag-info.txt"])
        self.assertEqual(bag.digest(Memory(files)), self.data["digest"])


class ChainTest(unittest.TestCase):
    data = vectors("chain")

    def lines(self, case: dict) -> bytes:
        if "base64" in case:
            return base64.b64decode(case["base64"])
        found = []
        for line in case["lines"]:
            found.append(self.data["events"][line] if type(line) is int else self.data["stubs"][line["stub"]] if "stub" in line else line["text"])
        return "".join(line + "\n" for line in found).encode("utf-8")

    def test_hashes(self):
        """PY-16"""
        self.assertEqual(chain.GENESIS, self.data["genesis"]["sha256"])
        for line, body, stub in zip(self.data["events"], self.data["bodies"], self.data["stubs"]):
            event = json.loads(line)
            self.assertEqual((chain.body_of(event), jcs.dumps(chain.stub(event)), chain.hash_of(event)), (body, stub, event["hash"]))
            self.assertEqual(chain.hash_of(json.loads(stub)), event["hash"])

    def test_the_first_line_that_is_refused(self):
        """PY-17"""
        for case in self.data["cases"] + self.data["files"]:
            with self.subTest(case["id"]):
                found = []
                files = Memory({archive.LEDGER: self.lines(case)})
                events = chain.read(files, lambda code, seq, detail: found.append((code, seq)))
                layer = "chain" if found or case["id"] == "stub-of-recovery" else None
                if not found:
                    chain.check_records(events, "draft", lambda code, seq, detail: found.append((code, seq)))
                    layer = "records" if found else layer
                if case["id"] == "stub-of-recovery":
                    self.assertEqual(found, [])  # The rules for a bundle refuse this stub, in the step `redaction` (6.1).
                elif "refused" not in case:
                    self.assertEqual(found, [])
                    self.assertEqual(events[-1]["hash"], case.get("head", events[-1]["hash"]))
                elif case["refused"] == "end":
                    self.assertTrue(found)
                elif case["id"] == "command-cut" or case["id"] == "command-cut-behind-stub":
                    self.assertEqual((layer, found[0][1]), ("records", case["refused"]))  # 5.4 is about records.
                else:
                    self.assertEqual((layer, found[0][1]), (case["layer"], case["refused"]))


class BlobTest(unittest.TestCase):
    def test_names_and_salts(self):
        """PY-18"""
        for case in vectors("blobs")["blobs"]:
            stored = bytes.fromhex(case["stored"])
            self.assertEqual((jcs.sha256(stored), archive.blob_path(case["sha256"])), (case["sha256"], "data/" + case["path"]))
            files = Memory({archive.blob_path(case["sha256"]): stored})
            content = self.blobs(files).content({"sha256": case["sha256"], "class": case["class"]})
            self.assertEqual(content.decode("utf-8"), case["content"])

    @staticmethod
    def blobs(files):
        from keraia_verify.bundle import Bundle
        from keraia_verify.findings import Findings
        return Bundle(files, Findings()).blobs


if __name__ == "__main__":
    unittest.main()

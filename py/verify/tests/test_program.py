# SPDX-License-Identifier: Apache-2.0
"""The program: exit codes, the JSON, what happens when something goes wrong, and the single file."""

import ast
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import material
from support import HERE

from keraia_verify import cli, jcs, schema, verify
from keraia_verify.archive import EXCLUDED

PROGRAM = HERE.parent
# Nothing of these reaches a network, runs a text as a program, or writes a file of its own accord.
MODULES = {"bisect", "collections", "datetime", "fractions", "functools", "hashlib", "html", "importlib", "json", "math", "os", "pathlib", "re", "signal", "stat",
           "struct", "subprocess", "sys", "threading", "time", "typing", "unicodedata", "urllib", "xml", "zlib"}


def run(*given: str, program: str = str(PROGRAM)) -> tuple:
    done = subprocess.run([sys.executable, "-I", program, *given], capture_output=True, text=True, cwd="/", timeout=120)
    return done.returncode, done.stdout, done.stderr


class SourceTest(unittest.TestCase):
    def test_what_it_is_made_of(self):
        """PY-01"""
        for path in (PROGRAM / "keraia_verify").glob("*.py"):
            tree = ast.parse(path.read_text(encoding="utf-8"))
            for node in ast.walk(tree):
                names = [alias.name for alias in node.names] if isinstance(node, ast.Import) else [node.module] if isinstance(node, ast.ImportFrom) and not node.level else []
                for name in names:
                    self.assertIn(name.split(".")[0], MODULES | {"keraia_verify"}, path.name)
                    self.assertFalse(name.startswith(("urllib.request", "html.server", "xmlrpc", "http")), path.name)
                    self.assertTrue(name != "subprocess" or path.name == "cli.py", path.name)
                if isinstance(node, ast.Call) and isinstance(node.func, ast.Name):
                    self.assertNotIn(node.func.id, ("eval", "exec", "__import__"), path.name)
                    if node.func.id == "open":
                        self.assertEqual([part.value for part in node.args[1:]], ["rb"], path.name)


class OldPythonTest(unittest.TestCase):
    def test_a_python_that_is_too_old_gives_no_verdict(self):
        """1 would say that the bundle is broken."""
        old = f"import runpy, sys; sys.version_info = (3, 9, 6); sys.argv = ['verify', 'x.zip']; runpy.run_path({str(PROGRAM)!r}, run_name='__main__')"
        done = subprocess.run([sys.executable, "-I", "-c", old], capture_output=True, text=True, cwd="/", timeout=120)
        self.assertEqual((done.returncode, done.stdout), (3, ""), done.stderr)
        self.assertIn("needs Python 3.12", done.stderr)


class ProgramTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.folder = tempfile.TemporaryDirectory()
        cls.paths = {}
        for name, case in (("draft", material.draft()), ("release", material.release()), ("check-bib", material.bibliography()), ("closed", material.draft(is_open=False))):
            cls.paths[name] = str(Path(cls.folder.name) / f"{name}.zip")
            Path(cls.paths[name]).write_bytes(case.pack())

    @classmethod
    def tearDownClass(cls):
        cls.folder.cleanup()

    def path(self, name: str, data: bytes) -> str:
        path = Path(self.folder.name) / name
        path.write_bytes(data)
        return str(path)

    def test_the_answer_fits_its_schema(self):
        """PY-24"""
        for name, path in self.paths.items():
            with self.subTest(name):
                code, out, errors = run("--json", path)
                answer = json.loads(out)
                self.assertEqual((code, answer["exit"], errors), (2, 2, ""))
                self.assertTrue(schema.valid("entities", "VerifyReport", answer))
                self.assertEqual([step["step"] for step in answer["steps"]], list(verify.STEPS))

    def test_no_verdict(self):
        """PY-25"""
        good = self.paths["draft"]
        for wanted, given in (("usage", []), ("usage", ["--nothing", good]), ("usage", ["--online", good]), ("usage", [good, good]), ("usage", ["--input"]),
                              ("unreadable", [good + ".not"]), ("unreadable", ["--input", good + ".not", self.paths["check-bib"]])):
            with self.subTest(given):
                code, out, errors = run("--json", *given)
                answer = json.loads(out)
                self.assertEqual((code, answer["exit"], answer["error"]["code"]), (3, 3, wanted))
                self.assertTrue(schema.valid("entities", "VerifyRefusal", answer))
                self.assertFalse(schema.valid("entities", "VerifyReport", answer))
                self.assertIn("NO VERDICT", run(*given)[2])

    def test_a_check_that_dies_or_hangs_gives_no_verdict(self):
        """PY-26"""
        for source, patience in (("import os; os.abort()", "60"), ("import time; time.sleep(60)", "0.3"), ("print('all is well')", "60"), ("raise MemoryError", "60"),
                                 ("print('{\"answer\": {\"exit\": 0}}', flush=True); raise SystemExit(5)", "60")):
            with self.subTest(source), mock.patch.object(cli, "_command", lambda source=source: [sys.executable, "-c", source]), self.assertRaises(verify.Refusal) as refused:
                cli.run(["--patience", patience, self.paths["draft"]])
            self.assertEqual(refused.exception.code, "internal")

    def test_a_defect_is_no_verdict(self):
        with mock.patch.object(verify.contents, "check_derived", side_effect=KeyError("x")), self.assertRaises(KeyError):
            verify.verify(self.paths["draft"])

    def test_the_text_cannot_steer_a_terminal(self):
        """PY-27"""
        self.assertEqual(cli.clean("a\x1b[2J\r\n\u202eb\x9b1m"), "a\uFFFD[2J\uFFFD\uFFFD\uFFFDb\uFFFD1m")
        case = material.draft()
        case.events[0]["data"]["name"] = "desk"
        files = case.files()
        head = json.loads(files["data/ledger/head.json"])
        head["guarantees"]["entries"][0]["text"] = "safe\x1b[2J\r"
        from damage import derived, of_head
        path = self.path("steer.zip", derived(case, of_head(lambda said: said.update(head))))
        code, out, _ = run(path)
        self.assertEqual(code, 1)
        self.assertNotIn("\x1b", out)
        self.assertNotIn("\r", out)

    def test_what_it_says_next_to_a_success(self):
        """PY-28"""
        code, out, _ = run(self.paths["release"])
        self.assertEqual(code, 2)
        for words in ("NOT FULLY CHECKED", "NC-TRUTH", "Compare the digest or the head", "The auditor noticed 35 of 35", "are errors that this person would find", "report"):
            self.assertIn(words, out)
        self.assertIn("nobody has signed it", run(self.paths["draft"])[1])
        self.assertIn("--input", run(self.paths["check-bib"])[1])

    def test_the_checked_file(self):
        """PY-29"""
        for data, wanted, codes in ((b"the file", 2, ["parser_missing"]), (b"another file", 1, ["other_file", "parser_missing"])):
            code, out, _ = run("--json", "--input", self.path("refs.bib", data), self.paths["check-bib"])
            self.assertEqual((code, [finding["code"] for finding in json.loads(out)["findings"] if finding["step"] == "input"]), (wanted, codes))

    def test_own_copies(self):
        """PY-30"""
        case = material.draft(is_open=False)
        folder = Path(self.folder.name) / "copies"
        folder.mkdir()
        files = case.files()
        for at, line in enumerate(files[EXCLUDED].splitlines()):
            ref = json.loads(line)["blob"]
            if ref["class"] == "source_text":
                (folder / f"{at}.txt").write_bytes(case.blobs[ref["sha256"]])
        other = self.path("other.txt", b"something else")
        code, out, _ = run("--json", "--copy", str(folder), "--copy", other, self.paths["closed"])
        answer = json.loads(out)
        self.assertEqual((code, answer["ignoredCopies"]), (2, [other]))
        self.assertEqual([finding["code"] for finding in answer["findings"] if finding["effect"] == "opens"], ["other_renderer"])
        self.assertNotIn("ignoredCopies", json.loads(run("--json", self.paths["closed"])[1]))

    def test_a_folder_gives_the_same_answer(self):
        """PY-31"""
        import damage
        with tempfile.TemporaryDirectory() as folder:
            top = damage.unpack(material.draft().files(), folder)
            before = sorted((path, os.stat(path).st_mtime_ns) for path in Path(top).rglob("*"))
            one, two = (json.loads(run("--json", path)[1]) for path in (top, self.paths["draft"]))
            self.assertEqual(before, sorted((path, os.stat(path).st_mtime_ns) for path in Path(top).rglob("*")))
        self.assertEqual({name: value for name, value in one.items() if name != "archive"}, {name: value for name, value in two.items() if name != "archive"})
        self.assertNotIn("archive", one)
        data = Path(self.paths["draft"]).read_bytes()
        self.assertEqual(two["archive"], {"sha256": jcs.sha256(data), "bytes": len(data)})

    def test_the_single_file(self):
        """PY-32"""
        with tempfile.TemporaryDirectory() as folder:
            made = []
            for name in ("one.pyz", "two.pyz"):
                path = Path(folder) / name
                subprocess.run([sys.executable, str(PROGRAM / "pack.py"), str(path)], check=True, capture_output=True)
                made.append(path.read_bytes())
            self.assertEqual(made[0], made[1])
            for bundle in self.paths.values():
                self.assertEqual(run("--json", bundle, program=str(path)), run("--json", bundle))


if __name__ == "__main__":
    unittest.main()

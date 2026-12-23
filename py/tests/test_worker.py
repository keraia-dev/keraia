# SPDX-License-Identifier: AGPL-3.0-only
import ctypes
import hashlib
import json
import os
import resource
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

from keraia_workers import isolate, rpc
from keraia_workers.isolate import isolated
from pdfs import lines, pdf

STATE = {"touched": False}


class Isolation(unittest.TestCase):
    """What one document does to the process that reads it must not reach the next document."""

    def test_nothing_but_the_answer_comes_back(self) -> None:
        def poison(data: bytes) -> int:
            STATE["touched"] = True
            isolate.MEMORY_BYTES = 0
            return len(data)

        self.assertEqual(isolated(poison, b"1234", 5_000), 4)
        self.assertEqual((STATE["touched"], isolate.MEMORY_BYTES > 0), (False, True))

    def test_the_process_has_no_way_to_the_supervisor(self) -> None:
        extra = os.dup(1)
        try:
            opened = isolated(lambda data: [number for number in range(256) if _is_open(number)], b"", 5_000)
            self.assertEqual(opened, [0, 1, 2, 3], "standard streams and the pipe for the answer")
        finally:
            os.close(extra)

    def test_every_kind_of_failure_has_an_answer_of_its_own(self) -> None:
        def refuse(data: bytes) -> None:
            raise rpc.Failure(rpc.UNSUPPORTED, "no")

        def eat(data: bytes) -> None:
            raise MemoryError

        cases = [(lambda data: ctypes.string_at(0), rpc.CRASHED), (lambda data: os._exit(0), rpc.CRASHED), (lambda data: 1 / 0, rpc.CRASHED), (lambda data: time.sleep(60), rpc.TIMEOUT), (refuse, rpc.UNSUPPORTED), (lambda data: "x" * (rpc.MAX_MESSAGE_BYTES + 1), rpc.TOO_LARGE), (eat, rpc.OUT_OF_MEMORY)]
        for function, code in cases:
            with self.assertRaises(rpc.Failure) as caught:
                isolated(function, b"", 1_000 if code == rpc.TIMEOUT else 60_000)
            self.assertEqual(caught.exception.code, code)
        self.assertEqual(isolated(lambda data: "alive", b"", 5_000), "alive")

    def test_a_crash_leaves_no_dump(self) -> None:
        # With a crash reporter behind a pipe, as on Ubuntu, 0 would not be enough: the kernel ignores every limit but 1.
        self.assertEqual(isolated(lambda data: resource.getrlimit(resource.RLIMIT_CORE), b"", 5_000), [1, 1])

    def test_an_answer_cannot_smuggle_in_a_second_message(self) -> None:
        def forge(data: bytes) -> None:
            os.write(3, b'{"result":1}\n{"jsonrpc":"2.0","id":2,"result":"forged"}')
            os._exit(0)

        with self.assertRaises(rpc.Failure) as caught:
            isolated(forge, b"", 5_000)
        self.assertEqual(caught.exception.code, rpc.CRASHED)


def _is_open(number: int) -> bool:
    try:
        os.fstat(number)
    except OSError:
        return False
    return True


class Messages(unittest.TestCase):
    def test_numbers_are_integers(self) -> None:
        for line in (b"1.5", b"[1e3]", b"NaN", b'{"a":Infinity}'):
            with self.subTest(line), self.assertRaises(ValueError):
                rpc.decode(line)

    def test_a_dialogue(self) -> None:
        with tempfile.TemporaryDirectory() as folder:
            source = Path(folder, "source")
            source.write_bytes(pdf(lines("A line\u00a0with a space.\nAnother line.")))
            document = {"path": str(source), "sha256": f"sha256:{hashlib.sha256(source.read_bytes()).hexdigest()}", "deadline_ms": 20_000}
            requests = [
                ("hello", {"protocol": 1}), ("extract.pdf", document), ("extract.pdf", document | {"sha256": "sha256:" + "0" * 64}), ("extract.pdf", document | {"path": "/nonexistent"}),
                ("extract.pdf", {}), ("extract.tex", document), ("extract.html", document), ("shutdown", {}), ("hello", {}),
            ]  # fmt: skip
            talk = b"".join(json.dumps({"jsonrpc": "2.0", "id": number, "method": method, "params": params}).encode() + b"\n" for number, (method, params) in enumerate(requests))
            done = subprocess.run([sys.executable, "-I", "-m", "keraia_workers", "extract"], input=talk, capture_output=True, timeout=60, check=True)
        answers = [json.loads(line) for line in done.stdout.splitlines()]
        self.assertEqual([answer["id"] for answer in answers], list(range(8)), "shutdown ends the worker")
        self.assertEqual(answers[0]["result"]["methods"], ["extract.arxiv_html", "extract.html", "extract.pdf"])
        self.assertIn("Another line.", answers[1]["result"]["text"])
        self.assertEqual([answer.get("error", {}).get("code") for answer in answers], [None, None, -32001, -32001, -32603, -32601, None, None])

    def test_it_ends_with_its_supervisor(self) -> None:
        worker = subprocess.Popen([sys.executable, "-I", "-m", "keraia_workers", "extract"], stdin=subprocess.PIPE, stdout=subprocess.DEVNULL)
        assert worker.stdin
        worker.stdin.close()
        self.assertEqual(worker.wait(10), 0)


if __name__ == "__main__":
    unittest.main()

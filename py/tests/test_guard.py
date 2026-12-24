# SPDX-License-Identifier: AGPL-3.0-only
import os
import signal
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

PROFILE = '(version 1)(allow default)(deny mach-lookup)(allow mach-lookup (global-name (param "TAG")))'
CHAIN = "import os, sys, time\nend = time.monotonic() + 1.5\nwhile time.monotonic() < end:\n    if os.fork(): os._exit(0)\n    os.setsid()\nopen(sys.argv[1], 'w')"


@unittest.skipUnless(sys.platform == "darwin", "Linux has PID namespaces instead")
class Ending(unittest.TestCase):
    def start(self, tag: str, *command: str) -> subprocess.Popen:
        return subprocess.Popen(["/usr/bin/sandbox-exec", "-D", f"TAG={tag}", "-p", PROFILE, *command], start_new_session=True)

    def test_parents_get_a_signal_before_their_children(self) -> None:
        from keraia_workers.guard import Guard

        tag = f"org.keraia.run.order{os.getpid()}"
        shell = self.start(tag, "/bin/sh", "-c", "/bin/sh -c '/bin/sleep 20; true'; true")
        guard = Guard()
        while guard.send(tag, 0) < 3:
            time.sleep(0.02)
        order: list[int] = []
        kill = os.kill

        def record(pid: int, number: int) -> None:
            order.append(pid)
            kill(pid, number)

        parents = {int(pid): int(parent) for pid, parent in (line.split() for line in subprocess.run(["/bin/ps", "-axo", "pid=,ppid="], capture_output=True, text=True, check=True).stdout.splitlines())}
        with mock.patch("os.kill", record):
            guard.send(tag, signal.SIGTERM)
        self.assertEqual(shell.wait(10), -signal.SIGTERM)
        guard.end(tag)
        self.assertEqual(order[0], shell.pid)
        self.assertEqual([parents[pid] for pid in order[1:]], order[:-1])

    def test_a_program_that_was_seen_before_it_was_in_its_sandbox_is_found_later_in_the_same_search(self) -> None:
        from keraia_workers.guard import SANDBOX_EXEC, Processes, Search

        tag = f"org.keraia.run.early{os.getpid()}"
        with tempfile.TemporaryDirectory() as folder:
            os.mkfifo(profile := f"{folder}/profile")
            # It waits for its rules, as one does for a moment on a busy machine.
            shell = subprocess.Popen(["/usr/bin/sandbox-exec", "-D", f"TAG={tag}", "-f", profile, "/bin/sh", "-c", "/bin/sleep 20; true"], start_new_session=True)
            processes = Processes()
            while processes.program(shell.pid) != SANDBOX_EXEC:
                time.sleep(0.001)
            search = Search(processes, tag)
            self.assertEqual(search.look()[0], [])
            Path(profile).write_text(PROFILE)
            while len(Search(processes, tag).find()) < 2:
                time.sleep(0.02)
            found = search.find()
            Search(processes, tag).send(signal.SIGKILL)
            shell.wait(10)
        self.assertIn(shell.pid, found)
        self.assertEqual(len(found), 2)

    def test_finding_nobody_is_certain_only_if_nobody_vanished_meanwhile(self) -> None:
        from keraia_workers.guard import Processes, Search

        for reaped in (True, False):
            with self.subTest(reaped=reaped):
                tag = f"org.keraia.run.look{os.getpid()}.{reaped}"
                program = self.start(tag, "/bin/sleep", "20")
                processes = Processes()
                while not Search(processes, tag).find():
                    time.sleep(0.02)
                search, all_of_them = Search(processes, tag), processes.all

                def ends_after_the_list_is_made(program: subprocess.Popen = program, all_of_them=all_of_them, reaped: bool = reaped) -> list[int]:
                    listed = all_of_them()
                    program.kill()
                    if reaped:
                        program.wait(10)
                    while not reaped and processes.status(program.pid):
                        time.sleep(0.001)
                    return listed

                with mock.patch.object(processes, "all", ends_after_the_list_is_made):
                    self.assertEqual(search.look(), ([], False), "it may have started another one")
                self.assertEqual(search.find(), [], "and the search comes to an end")
                program.wait(10)

    def test_programs_that_fork_and_exit_all_the_time_are_caught(self) -> None:
        from keraia_workers.guard import Guard

        guard = Guard()
        with tempfile.TemporaryDirectory() as folder:
            for turn in range(20):
                tag = f"org.keraia.run.chain{os.getpid()}.{turn}"
                for first in [self.start(tag, sys.executable, "-I", "-c", CHAIN, f"{folder}/{turn}.{number}") for number in range(6)]:
                    first.wait()
                self.assertGreater(guard.end(tag), 0)
            time.sleep(2)
            self.assertEqual(list(Path(folder).iterdir()), [])


if __name__ == "__main__":
    unittest.main()

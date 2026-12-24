# SPDX-License-Identifier: AGPL-3.0-only
"""Finds and ends every process of a sandbox on macOS. Runs outside the sandbox and reads no untrusted data.

A process can leave its group (`setsid`), its parent (a double fork) and its environment (`env -i`),
but never its sandbox. Every sandbox we start allows the lookup of one service name that no other
sandbox allows. The kernel answers whether a process may look it up, so the name is a tag that a
process cannot take off. Nothing is ever killed by a remembered number.

When stdin ends, the server is gone, and everything it left running is ended. Linux does all this
itself: `bwrap --die-with-parent` and a PID namespace.
"""

import contextlib
import ctypes
import os
import select
import signal
import sys
import time
from typing import Any

from .rpc import decode, encode

FILTER_GLOBAL_NAME = 2
NO_REPORT = 0x40000000
RUSAGE_INFO_V2 = 2
PROC_PIDT_SHORTBSDINFO = 13
ZOMBIE = 5
SAMPLE_SECONDS = 0.5
SANDBOX_EXEC = b"/usr/bin/sandbox-exec"


class Processes:
    def __init__(self) -> None:
        self.library = ctypes.CDLL(None, use_errno=True)
        # A variadic function: the arguments after the third are passed differently.
        self.library.sandbox_check.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int]

    def all(self) -> list[int]:
        room = self.library.proc_listallpids(None, 0) + 256
        buffer = (ctypes.c_int * room)()
        return list(buffer[: max(self.library.proc_listallpids(buffer, ctypes.sizeof(buffer)), 0)])

    def kind(self, pid: int, tag: bytes) -> str:
        """Whether a process is `tagged`, an `other`, `dead`, `early`, or `unclear`: about to go, or not quite there yet.

        `early` is a `sandbox-exec` that is not in its sandbox yet. It has started nothing, but it may get the tag.

        For a process that the kernel does not find the sandbox answers as for one that may do nothing. So
        that answer counts only if the process was found before and after the question.
        """

        def denied(*question: Any) -> bool:
            return bool(self.library.sandbox_check(pid, *question))

        before = self.status(pid)
        # Asked first: it takes on its sandbox before it becomes the program, so one that is a program by now has the tag.
        early = self.program(pid) == SANDBOX_EXEC
        if not denied(None, 0):  # outside a sandbox everything is allowed
            return "early" if early else "other"
        names = [ctypes.c_char_p(name) for name in (tag, b"org.keraia.nobody")]
        if [denied(b"mach-lookup", FILTER_GLOBAL_NAME | NO_REPORT, name) for name in names] == [False, True]:
            return "tagged"
        if before and self.status(pid):
            return "other"
        return "dead" if self.status(pid, exiting=True) == ZOMBIE else "unclear"

    def status(self, pid: int, *, exiting: bool = False) -> int:
        """0 if the kernel does not find the process. One that is exiting is found only on request."""
        info = (ctypes.c_uint32 * 16)()
        return info[3] if self.library.proc_pidinfo(pid, PROC_PIDT_SHORTBSDINFO, ctypes.c_uint64(exiting), info, 64) > 0 else 0

    def program(self, pid: int) -> bytes:
        path = ctypes.create_string_buffer(4096)
        return path.value if self.library.proc_pidpath(pid, path, len(path)) > 0 else b""

    def usage(self, pid: int, field: int) -> int:
        usage = (ctypes.c_uint64 * 64)()
        return 0 if self.library.proc_pid_rusage(pid, RUSAGE_INFO_V2, ctypes.byref(usage)) else usage[field]

    # The fields of `rusage_info_v2` follow the 16 bytes of `ri_uuid`.
    def footprint(self, pid: int) -> int:
        return self.usage(pid, 2 + 7)

    def started(self, pid: int) -> int:
        return self.usage(pid, 2 + 8)


class Search:
    """Looks for the processes of one sandbox until it is certain that there are none.

    The list of processes is one consistent picture, but each is checked a moment later. One that is gone
    by then may have started another that is not in the list. So a look that finds nobody proves something
    only if nobody vanished during it. Then no process with the tag existed when the list was made, and none
    can appear, because only a process with the tag can start one. A process known to be of another kind is
    not checked again, so every further look is fast enough to catch a program that forks and exits all the time.
    """

    def __init__(self, processes: Processes, tag: str):
        self.processes = processes
        self.tag = tag.encode()
        self.others = {0, 1, os.getpid()}
        self.deadline = time.monotonic() + 10

    def look(self) -> tuple[list[int], bool]:
        """Who is there, and whether that is certain."""
        if time.monotonic() > self.deadline:
            raise RuntimeError("the processes of the sandbox do not end")
        found, certain = [], True
        for pid in self.processes.all():
            if pid in self.others:
                continue
            kind = self.processes.kind(pid, self.tag)
            if kind == "tagged":
                found.append(pid)
                continue
            if kind in ("other", "dead"):
                self.others.add(pid)
            certain = certain and kind in ("other", "early")
        return found, certain

    def find(self) -> list[int]:
        while True:
            found, certain = self.look()
            if found or certain:
                return found

    def send(self, number: int) -> int:
        """Parents first: a shell whose `sleep` is killed before it is itself goes on with the next command."""
        found = self.find()
        for pid in sorted(found, key=self.processes.started):
            with contextlib.suppress(ProcessLookupError):
                os.kill(pid, number)
        return len(found)


class Guard:
    def __init__(self) -> None:
        self.processes = Processes()
        self.limits: dict[str, int] = {}
        self.exceeded: set[str] = set()

    def send(self, tag: str, number: int) -> int:
        return Search(self.processes, tag).send(number)

    def end(self, tag: str) -> int:
        """Kills until nothing is left. Returns how many there were when it first found any."""
        search = Search(self.processes, tag)
        first = 0
        while count := search.send(signal.SIGKILL):
            first = first or count
        return first

    def sample(self) -> None:
        """macOS has no memory limit that a process cannot avoid, so the sum is checked from outside."""
        for tag, limit in self.limits.items():
            if limit and sum(map(self.processes.footprint, Search(self.processes, tag).find())) > limit:
                self.exceeded.add(tag)
                self.end(tag)

    def answer(self, method: str, params: dict[str, Any]) -> Any:
        tag = params.get("tag", "")
        match method:
            case "guard.open":
                self.limits[tag] = params["memory_bytes"]
                return {}
            case "guard.signal":
                return {"count": self.send(tag, params["signal"])}
            case "guard.close":
                self.limits.setdefault(tag, 0)
                left = self.end(tag)
                del self.limits[tag]
                exceeded = tag in self.exceeded
                self.exceeded.discard(tag)
                return {"left": left, "memory_exceeded": exceeded}
        raise ValueError(f"unknown method {method}")


def main() -> None:
    guard = Guard()
    data = b""
    while True:
        waiting = SAMPLE_SECONDS if any(guard.limits.values()) else None
        if not select.select([0], [], [], waiting)[0]:
            guard.sample()
            continue
        part = os.read(0, 1 << 16)
        if not part:
            break
        *lines, data = (data + part).split(b"\n")
        for line in lines:
            request = decode(line)
            reply: dict[str, Any] = {"jsonrpc": "2.0", "id": request["id"]}
            if request["method"] == "hello":
                reply["result"] = {"methods": ["guard.close", "guard.open", "guard.signal"]}
            else:
                reply["result"] = guard.answer(request["method"], request["params"])
            sys.stdout.buffer.write(encode(reply) + b"\n")
            sys.stdout.buffer.flush()
    # The server is gone. A program it has just started may not carry its tag yet, so look for a while.
    until = time.monotonic() + 3 if guard.limits else 0
    while time.monotonic() < until:
        for tag in guard.limits:
            guard.end(tag)
        time.sleep(0.05)


if __name__ == "__main__":
    main()

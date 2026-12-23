# SPDX-License-Identifier: AGPL-3.0-only
"""Runs one document in a process of its own.

A parser of hostile input can be taken over. The worker therefore never parses anything itself: it
forks, the child gets the bytes in memory, and dies with its answer. So a document can spoil only
its own extraction, never that of the next one, and never the protocol: the child has no access to
the pipes of the supervisor, and its answer is parsed and written again by the parent.
"""

import os
import resource
import select
import signal
import sys
import time
from collections.abc import Callable
from typing import Any

from .rpc import CRASHED, MAX_MESSAGE_BYTES, OUT_OF_MEMORY, TIMEOUT, TOO_LARGE, Failure, decode, encode

MEMORY_BYTES = 3 * 1024 * 1024 * 1024


def no_core_dump() -> None:
    """The memory of this process is somebody's document, and a crash reporter outside the sandbox must not get it.

    Linux ignores the limit if dumps go to a program (`core_pattern` with a pipe, as on Ubuntu), except for the value 1.
    """
    resource.setrlimit(resource.RLIMIT_CORE, (1, 1))


def isolated(function: Callable[[bytes], Any], data: bytes, deadline_ms: int) -> Any:
    end = time.monotonic() + deadline_ms / 1000
    reader, writer = os.pipe()
    pid = os.fork()
    if pid == 0:
        _child(function, data, writer)
    os.close(writer)
    try:
        answer = _read(reader, end)
        if answer is None:
            raise Failure(TIMEOUT, "the document took too long")
    finally:
        os.close(reader)
        os.kill(pid, signal.SIGKILL)  # not reaped yet, so the number still belongs to the child
        os.waitpid(pid, 0)
    try:
        message = decode(answer)
    except ValueError:
        raise Failure(CRASHED, "the process that read the document died") from None
    if "failure" in message:
        raise Failure(int(message["failure"]["code"]), str(message["failure"]["message"]))
    return message["result"]


def _read(reader: int, end: float) -> bytes | None:
    parts: list[bytes] = []
    size = 0
    while True:
        left = end - time.monotonic()
        if left <= 0 or not select.select([reader], [], [], left)[0]:
            return None
        part = os.read(reader, 1 << 20)
        if not part:
            return b"".join(parts)
        size += len(part)
        if size > MAX_MESSAGE_BYTES:
            raise Failure(TOO_LARGE, "the text of the document is larger than a message may be")
        parts.append(part)


def _child(function: Callable[[bytes], Any], data: bytes, writer: int) -> None:
    status = 1
    try:
        os.dup2(os.open(os.devnull, os.O_RDWR), 0)
        os.dup2(2, 1)
        os.dup2(writer, 3)
        os.closerange(4, 256)
        if sys.platform == "linux":  # macOS accepts the call and does not enforce it
            resource.setrlimit(resource.RLIMIT_AS, (MEMORY_BYTES, MEMORY_BYTES))
        no_core_dump()
        try:
            answer = encode({"result": function(data)})
        except Failure as failure:
            answer = encode({"failure": {"code": failure.code, "message": str(failure)}})
        except MemoryError:
            answer = encode({"failure": {"code": OUT_OF_MEMORY, "message": "the document needs too much memory"}})
        with os.fdopen(3, "wb") as output:
            output.write(answer)
        status = 0
    except BaseException as error:  # noqa: BLE001 - nothing may return into the parent's code
        print(f"document process: {type(error).__name__}: {error}", file=sys.stderr, flush=True)
    finally:
        os._exit(status)

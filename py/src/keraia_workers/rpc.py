# SPDX-License-Identifier: AGPL-3.0-only
"""JSON-RPC 2.0 over stdio: one message per line, LF only, UTF-8, integers only (spec 9.6)."""

import json
import os
import sys
from collections.abc import Callable
from typing import Any

from . import PROTOCOL, __version__

MAX_MESSAGE_BYTES = 32 * 1024 * 1024

UNSUPPORTED = -32001
TIMEOUT = -32002
CRASHED = -32003
OUT_OF_MEMORY = -32004
TOO_LARGE = -32005


class Failure(Exception):
    """An answer the supervisor understands; any other exception is reported as an internal error."""

    def __init__(self, code: int, message: str):
        super().__init__(message)
        self.code = code


def _refuse_number(text: str) -> None:
    raise ValueError(f"numbers in messages are integers, got {text}")


def decode(line: bytes) -> Any:
    return json.loads(line.decode("utf-8"), parse_float=_refuse_number, parse_constant=_refuse_number)


def encode(message: Any) -> bytes:
    return json.dumps(message, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode("utf-8")


def serve(
    worker: str,
    methods: dict[str, Callable[[dict[str, Any]], Any]],
    models: list[dict[str, str]] | None = None,
) -> None:
    """Answers requests until stdin ends: a worker never outlives its supervisor."""
    # Whatever a library prints must not end up between two messages.
    output = os.fdopen(os.dup(1), "wb")
    os.dup2(2, 1)

    def hello(params: dict[str, Any]) -> Any:
        return {
            "protocol": PROTOCOL,
            "worker": worker,
            "version": __version__,
            "methods": sorted(methods),
            "models": models or [],
        }

    table = {"hello": hello, "shutdown": lambda params: None, **methods}
    while line := sys.stdin.buffer.readline(MAX_MESSAGE_BYTES + 1):
        if len(line) > MAX_MESSAGE_BYTES or not line.endswith(b"\n"):
            sys.exit("a message is too long or incomplete")
        request = decode(line)
        identity, method = request.get("id"), request.get("method")
        reply: dict[str, Any] = {"jsonrpc": "2.0", "id": identity}
        try:
            if method not in table:
                raise Failure(-32601, f"unknown method {method!r}")
            reply["result"] = table[method](request.get("params") or {})
            data = encode(reply)
            if len(data) >= MAX_MESSAGE_BYTES:
                raise Failure(TOO_LARGE, "the result is larger than a message may be")
        except Failure as failure:
            data = encode({"jsonrpc": "2.0", "id": identity, "error": {"code": failure.code, "message": str(failure)}})
        except Exception as error:  # noqa: BLE001 - one bad request must not take the worker down
            print(f"{method}: {type(error).__name__}: {error}", file=sys.stderr, flush=True)
            data = encode({"jsonrpc": "2.0", "id": identity, "error": {"code": -32603, "message": type(error).__name__}})
        output.write(data + b"\n")
        output.flush()
        if method == "shutdown":
            return

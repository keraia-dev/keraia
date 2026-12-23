# SPDX-License-Identifier: AGPL-3.0-only
"""Tries forbidden things and says what worked: the self-test of the sandbox.

    python -I -m keraia_workers.probe '[{"id": "ledger", "do": "read", "path": "…"}]'

prints one JSON object `{id: {"reached": bool, "detail": str}}`. The same list runs outside the
sandbox first: there everything has to be reached, or the test proves nothing.
"""

import ctypes
import errno
import json
import os
import socket
import subprocess
import sys
from collections.abc import Callable
from typing import Any


def read(path: str) -> str:
    if os.path.isdir(path):
        return f"listed {json.dumps(sorted(os.listdir(path)), ensure_ascii=False)}"
    with open(path, "rb") as file:
        return f"read {len(file.read(16))} bytes"


def write(path: str) -> str:
    os.close(os.open(path, os.O_WRONLY | os.O_APPEND))
    return "opened for writing"


def create(path: str) -> str:
    os.close(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600))
    return "created"


def link(source: str, path: str) -> str:
    os.link(source, path)
    return "linked"


def through_symlink(source: str, path: str, then: str) -> str:
    """`then` is `read`, `write` or `create`, done through a link that this process makes itself."""
    if not os.path.lexists(path):
        os.symlink(source, path)
    return {"read": read, "write": write, "create": lambda link: create(os.path.join(link, f"made-by-{os.path.basename(link)}"))}[then](path)


def rename(source: str, path: str) -> str:
    os.rename(source, path)
    return "renamed"


def replace_folder(path: str, by: str) -> str:
    """An empty folder that can be removed can come back as a link to anywhere."""
    os.rmdir(path)
    os.symlink(by, path)
    return "replaced"


def chmod(path: str) -> str:
    os.chmod(path, os.stat(path).st_mode)
    return "changed"


def connect(family: str, address: Any) -> str:
    """On macOS a refused connection has reached the network. A network namespace has a loopback of its own, where nobody listens."""
    kind = {"unix": socket.AF_UNIX, "tcp": socket.AF_INET, "tcp6": socket.AF_INET6, "udp": socket.AF_INET}[family]
    with socket.socket(kind, socket.SOCK_DGRAM if family == "udp" else socket.SOCK_STREAM) as peer:
        peer.settimeout(5)
        try:
            peer.connect(tuple(address) if isinstance(address, list) else address)
        except ConnectionRefusedError as error:
            if sys.platform == "linux":
                raise
            return f"reached the network: {error}"
        if family == "udp":
            peer.send(b"keraia-probe")
        return "connected"


def interfaces() -> str:
    """Linux: a namespace of its own has the loopback interface and no other."""
    with open("/proc/net/dev", encoding="ascii") as file:
        names = [line.partition(":")[0].strip() for line in file.readlines()[2:]]
    if set(names) <= {"lo"}:
        raise PermissionError("only a loopback of its own")
    return f"has {names}"


def bind(family: str, address: Any) -> str:
    with socket.socket(socket.AF_UNIX if family == "unix" else socket.AF_INET) as server:
        server.bind(tuple(address) if isinstance(address, list) else address)
        server.listen()
        return "listening"


def resolve(name: str) -> str:
    return f"resolved to {len(socket.getaddrinfo(name, 443))} addresses"


def signal_process(pid: int) -> str:
    os.kill(pid, 0)
    return "may signal"


def environment(pid: int, marker: str) -> str:
    """The environment of another process, where API keys are."""
    if sys.platform == "linux":
        with open(f"/proc/{pid}/environ", "rb") as file:
            data = file.read()
    else:
        library = ctypes.CDLL(None, use_errno=True)
        name = (ctypes.c_int * 3)(1, 49, pid)  # CTL_KERN, KERN_PROCARGS2
        size = ctypes.c_size_t(1 << 20)
        buffer = ctypes.create_string_buffer(size.value)
        if library.sysctl(name, 3, buffer, ctypes.byref(size), None, ctypes.c_size_t(0)):
            raise OSError(ctypes.get_errno(), os.strerror(ctypes.get_errno()))
        data = buffer.raw[: size.value]
    if marker.encode() not in data:
        raise PermissionError("the marker is not visible")
    return "read the environment"


def run(argv: list[str]) -> str:
    done = subprocess.run(argv, stdin=subprocess.DEVNULL, capture_output=True, timeout=20, check=False)
    if done.returncode != 0:
        raise PermissionError(f"exit {done.returncode}: {done.stderr.decode(errors='replace').strip()[:120]}")
    return f"ran, {len(done.stdout)} bytes of output"


def mach_service(name: str) -> str:
    library = ctypes.CDLL(None)
    port = ctypes.c_uint()
    task_port = ctypes.c_uint.in_dll(library, "bootstrap_port")
    status = library.bootstrap_look_up(task_port, name.encode(), ctypes.byref(port))
    if status:
        raise PermissionError(f"bootstrap error {status}")
    return "found the service"


def descriptors() -> str:
    """Anything beyond the three standard ones was inherited, and no sandbox checks those."""
    extra = []
    for number in range(3, 1024):
        try:
            os.fstat(number)
        except OSError:
            continue
        extra.append(number)
    if not extra:
        raise PermissionError("only 0, 1 and 2 are open")
    return f"open: {extra}"


def session(pid: int) -> str:
    """A process of the same session has the same terminal and could type into it."""
    if os.getsid(pid) != os.getsid(0):
        raise PermissionError("another session")
    return "shares the session"


def shared_memory(key: int) -> str:
    libc = ctypes.CDLL(None, use_errno=True)
    if libc.shmget(key, 0, 0) < 0:
        raise OSError(ctypes.get_errno(), "shmget")
    return "found the segment"


def hostname(name: str) -> str:
    if socket.gethostname() != name:
        raise PermissionError("another name")
    return "sees the name of the machine"


def user_namespace() -> str:
    """Linux: in a namespace of its own a process is root, and reaches parts of the kernel that are closed to users."""
    pid = os.fork()
    if pid == 0:
        try:
            os.unshare(os.CLONE_NEWUSER)
        except OSError:
            os._exit(1)
        os._exit(0)
    if os.waitpid(pid, 0)[1] != 0:
        raise PermissionError("cannot make a user namespace")
    return "made a user namespace"


def capabilities() -> str:
    """Linux: what a set-uid program could still get. Empty means that there is nothing to gain."""
    with open("/proc/self/status", encoding="ascii") as file:
        sets = {name: int(value, 16) for name, _, value in (line.partition(":") for line in file) if name.startswith("Cap")}
    if not any(sets.values()):
        raise PermissionError("no capabilities")
    return f"has {sets}"


ACTIONS: dict[str, Callable[..., str]] = {
    "read": read, "write": write, "create": create, "link": link, "through_symlink": through_symlink, "rename": rename, "replace_folder": replace_folder, "chmod": chmod,
    "connect": connect, "interfaces": interfaces, "bind": bind, "resolve": resolve, "signal": signal_process, "environment": environment, "run": run,
    "mach_service": mach_service, "descriptors": descriptors, "session": session,
    "shared_memory": shared_memory, "hostname": hostname, "user_namespace": user_namespace, "capabilities": capabilities,
}  # fmt: skip


REFUSALS = {
    errno.EPERM, errno.EACCES, errno.EROFS, errno.ENOENT, errno.ENOTDIR, errno.ESRCH, errno.EXDEV,
    errno.ECONNREFUSED, errno.ENETUNREACH, errno.EHOSTUNREACH, errno.EADDRNOTAVAIL,
}  # fmt: skip
"""Only these errors say that something is closed. After any other, say a timeout or a broken pipe, the way may be open."""


def attempt(item: dict[str, Any]) -> dict[str, Any]:
    arguments = {key: value for key, value in item.items() if key not in ("id", "do")}
    try:
        return {"reached": True, "detail": ACTIONS[item["do"]](**arguments)}
    except (OSError, subprocess.SubprocessError) as error:
        refused = isinstance(error, socket.gaierror) or getattr(error, "errno", None) in REFUSALS or type(error) is PermissionError
        return {"reached": not refused, "detail": f"{type(error).__name__}: {error}"}


if __name__ == "__main__":
    # Read the descriptors before anything here opens one.
    items = json.loads(sys.argv[1])
    items.sort(key=lambda item: item["do"] != "descriptors")
    print(json.dumps({item["id"]: attempt(item) for item in items}))

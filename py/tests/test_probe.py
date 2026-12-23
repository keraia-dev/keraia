# SPDX-License-Identifier: AGPL-3.0-only
"""The sandbox tests are only as good as the probe: what it did reach it must report as reached."""

import json
import socket
import subprocess
import sys
import tempfile
import threading
import unittest
from pathlib import Path


def probe(*items: dict) -> dict:
    done = subprocess.run([sys.executable, "-I", "-m", "keraia_workers.probe", json.dumps(items)], capture_output=True, timeout=60, check=True)
    return json.loads(done.stdout)


class Connect(unittest.TestCase):
    def test_a_connection_counts_even_if_the_other_side_hangs_up_at_once(self) -> None:
        with tempfile.TemporaryDirectory(dir="/tmp") as folder, socket.socket(socket.AF_UNIX) as unix, socket.create_server(("127.0.0.1", 0)) as tcp:
            unix.bind(str(Path(folder, "s")))
            unix.listen(300)

            def hang_up(server: socket.socket) -> None:
                while True:
                    try:
                        server.accept()[0].close()
                    except OSError:
                        return

            for server in (unix, tcp):
                threading.Thread(target=hang_up, args=(server,), daemon=True).start()
            items = [{"id": f"{number} {family}", "do": "connect", "family": family, "address": address} for number in range(200) for family, address in (("unix", str(Path(folder, "s"))), ("tcp", ["127.0.0.1", tcp.getsockname()[1]]))]
            results = probe(*items)
        self.assertEqual([(name, result["detail"]) for name, result in results.items() if not result["reached"]], [])
        self.assertEqual(len(results), 400)

    def test_silence_is_not_isolation(self) -> None:
        with socket.create_server(("127.0.0.1", 0), backlog=0) as full:
            # Nobody accepts, so after a few connections the next ones get no answer at all.
            address = full.getsockname()
            waiting = [socket.socket() for _ in range(8)]
            for peer in waiting:
                peer.setblocking(False)
                peer.connect_ex(address)
            result = probe({"id": "x", "do": "connect", "family": "tcp", "address": list(address)})["x"]
            for peer in waiting:
                peer.close()
        self.assertTrue(result["reached"], result["detail"])

    def test_only_a_refusal_counts_as_one(self) -> None:
        with tempfile.TemporaryDirectory() as folder:
            file = Path(folder, "file")
            file.write_text("x")
            items = [{"id": "missing", "do": "read", "path": f"{folder}/none"}, {"id": "too long", "do": "read", "path": f"{folder}/{'x' * 300}"}, {"id": "exists", "do": "create", "path": str(file)}]
            self.assertEqual({name: result["reached"] for name, result in probe(*items).items()}, {"missing": False, "too long": True, "exists": True})


if __name__ == "__main__":
    unittest.main()

# SPDX-License-Identifier: Apache-2.0
"""Makes one file of the verifier with its tables and schemas: `python3 pack.py [keraia-verify.pyz]`. The same sources give the same bytes."""

import hashlib
import sys
import zipfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

from keraia_verify.data import FOLDERS  # noqa: E402

ROOT = HERE.parents[1]


def content() -> dict:
    found = {"__main__.py": HERE / "__main__.py", "LICENSE": ROOT / "LICENSES/Apache-2.0.txt"}
    found |= {f"keraia_verify/{path.name}": path for path in (HERE / "keraia_verify").glob("*.py")}
    for folder in FOLDERS:
        found |= {f"keraia_verify/data/{folder}/{path.name}": path for path in (ROOT / folder).iterdir() if path.is_file()}
    return {name: path.read_bytes() for name, path in sorted(found.items())}


def pack(target: str) -> str:
    with open(target, "wb") as out:
        out.write(b"#!/usr/bin/env python3\n")
        with zipfile.ZipFile(out, "a") as archive:
            for name, data in content().items():
                entry = zipfile.ZipInfo(name, (1980, 1, 1, 0, 0, 0))
                entry.external_attr = 0o644 << 16
                archive.writestr(entry, data)
    Path(target).chmod(0o755)
    return hashlib.sha256(Path(target).read_bytes()).hexdigest()


if __name__ == "__main__":
    name = sys.argv[1] if len(sys.argv) > 1 else "keraia-verify.pyz"
    print(f"sha256:{pack(name)}  {name}")

# SPDX-License-Identifier: AGPL-3.0-only
"""Real papers for the tests, all under CC BY 4.0 and pinned by hash. They are fetched, never committed.

    python tests/papers.py

Pages of arXiv are generated anew from time to time, so that one comes from a dated snapshot of the
Internet Archive. If a publisher replaces a file, the fetch fails and the pin has to be looked at.
"""

import hashlib
import sys
import urllib.request
from pathlib import Path

FOLDER = Path(__file__).parent / ".papers"
PAPERS = {
    "two-columns.pdf": ("https://aclanthology.org/2023.emnlp-main.398.pdf", "ae9868f07f0f7ffaae5346778f79b7827d9ec6b13b1e6aae4dff6b2ffc37a2e1"),
    "formulas.pdf": ("https://jmlr.org/papers/volume21/19-985/19-985.pdf", "e230603db00b59b945f5cb3d08fd4b28efa1560179c6fa32a91250e630a76739"),
    "medicine.pdf": ("https://journals.plos.org/plosone/article/file?id=10.1371/journal.pone.0256996&type=printable", "1b649af7af9d0da78eefba552c5c0eee93e10c54ac785c24740794c9ee45ad6f"),
    "latexml.html": ("https://web.archive.org/web/20250324020342id_/https://arxiv.org/html/2503.16581v1", "152b33b2d83da92474f4be47c596658670cb64e360807849266da5e1dac9e9f9"),
}


def paper(name: str) -> bytes:
    path = FOLDER / name
    if not path.is_file():
        raise FileNotFoundError(f"{path} is missing: run `python tests/papers.py` first")
    data = path.read_bytes()
    if hashlib.sha256(data).hexdigest() != PAPERS[name][1]:
        raise ValueError(f"{path} is not the pinned file")
    return data


def main() -> None:
    FOLDER.mkdir(exist_ok=True)
    for name, (url, expected) in PAPERS.items():
        path = FOLDER / name
        if path.is_file() and hashlib.sha256(path.read_bytes()).hexdigest() == expected:
            continue
        with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "keraia/0.1.0"}), timeout=60) as response:
            data = response.read(50_000_000)
        if hashlib.sha256(data).hexdigest() != expected:
            sys.exit(f"{url} no longer gives the pinned file")
        path.write_bytes(data)
        print(f"{name}: {len(data)} bytes")


if __name__ == "__main__":
    main()

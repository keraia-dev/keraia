# SPDX-License-Identifier: AGPL-3.0-only
"""Pinned local checker models: fetching, and verifying what is on disk before it is loaded.

Every file is pinned by SHA-256 together with the revision it came from. Only safetensors weights
are listed: a pickle runs code when it is loaded. Fetching is the only thing in this package that
uses the network; it runs outside the sandbox and only when a person asks for it.
"""

import hashlib
import os
import sys
import urllib.request
from dataclasses import dataclass
from pathlib import Path

from . import __version__


@dataclass(frozen=True)
class Model:
    repository: str
    revision: str
    license: str
    weights: str
    """Name of the weights file; its hash identifies the model in the ledger."""
    template: str
    """How the document and the claim are put together, as in the authors' code."""
    files: dict[str, str]


MODELS = {
    # Template and scoring: https://github.com/derenlei/FactCG, factcg/utils.py and inference.py (MIT).
    "factcg-deberta-v3-large": Model(
        repository="yaxili96/FactCG-DeBERTa-v3-Large",
        revision="0430e3509dbd28d2dff7a117c0eae25359ff3e80",
        license="MIT",
        weights="model.safetensors",
        template=(
            "{document}\n\nChoose your answer: based on the paragraph above can we conclude that \"{claim}\"?\n\n"
            "OPTIONS:\n- Yes\n- No\nI think the answer is "
        ),
        files={
            "added_tokens.json": "dc046d04c9b0ada7ae6f1dc89c465801799acdf0c9a6aab8c15a1b2d5ca4e91f",
            "config.json": "6cd7a7f11c44516a4a8e4378514ee0c18e4bf5fa252857fd56254db2e4279184",
            "model.safetensors": "379a343d1ca25c9dfe24ae149f76cc958ea4f09c00dae88bd49bbbf58c749d5e",
            "special_tokens_map.json": "9463f61e1b109a8eb4688b829260d7c6b1e6dff04c98ff7269bb89e2b92369b9",
            "tokenizer.json": "05402ffae6dd382a8491b1d29bfc139bec5d332662e86a026f433ce54c25c202",
            "tokenizer_config.json": "557b3d33d3f41b81ad769244e506549e98a1857d41dd58160aacd4d98d710b5a",
        },
    ),
}


class ModelError(Exception):
    """The files on disk are not the pinned model."""


def file_hash(path: Path) -> str:
    with path.open("rb") as file:
        return hashlib.file_digest(file, "sha256").hexdigest()


def verify(name: str, directory: Path) -> Model:
    """Refuses a missing or different file. Extra files are never looked at."""
    model = MODELS[name]
    for file, expected in model.files.items():
        path = directory / file
        if not path.is_file():
            raise ModelError(f"{file} is missing in {directory}")
        if file_hash(path) != expected:
            raise ModelError(f"{file} in {directory} does not match its pinned hash")
    return model


def fetch(name: str, directory: Path) -> None:
    model = MODELS[name]
    directory.mkdir(parents=True, exist_ok=True)
    for file, expected in model.files.items():
        path = directory / file
        if path.is_file() and file_hash(path) == expected:
            print(f"{file}: present", flush=True)
            continue
        url = f"https://huggingface.co/{model.repository}/resolve/{model.revision}/{file}"
        request = urllib.request.Request(url, headers={"User-Agent": f"keraia/{__version__}"})
        partial = directory / f"{file}.part"
        digest = hashlib.sha256()
        with urllib.request.urlopen(request, timeout=60) as response, partial.open("wb") as output:
            while chunk := response.read(1 << 20):
                digest.update(chunk)
                output.write(chunk)
        if digest.hexdigest() != expected:
            partial.unlink()
            raise ModelError(f"{file} was downloaded with an unexpected hash")
        os.replace(partial, path)
        print(f"{file}: fetched", flush=True)


if __name__ == "__main__":
    if len(sys.argv) != 3 or sys.argv[1] not in MODELS:
        sys.exit(f"usage: python -m keraia_workers.models {{{','.join(MODELS)}}} DIRECTORY")
    fetch(sys.argv[1], Path(sys.argv[2]))

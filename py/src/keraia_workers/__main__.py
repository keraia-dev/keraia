# SPDX-License-Identifier: AGPL-3.0-only
"""python -I -m keraia_workers extract | support MODEL DIRECTORY"""

import hashlib
import sys
from pathlib import Path
from typing import Any

from .isolate import isolated
from .rpc import UNSUPPORTED, Failure, serve


def extract(kind: str) -> Any:
    def answer(params: dict[str, Any]) -> Any:
        try:
            data = Path(params["path"]).read_bytes()
        except OSError as error:
            raise Failure(UNSUPPORTED, f"cannot read the document: {error.strerror}") from None
        if f"sha256:{hashlib.sha256(data).hexdigest()}" != params["sha256"]:
            raise Failure(UNSUPPORTED, "the document is not the one that was announced")
        return isolated(lambda data: _extractor(kind)(data), data, params["deadline_ms"])

    return answer


def _extractor(kind: str) -> Any:
    from . import markup, pdf  # only in the process that reads the document

    return {"pdf": pdf.extract, "arxiv_html": markup.arxiv_html, "html": markup.html}[kind]


def main(arguments: list[str]) -> None:
    match arguments:
        case ["extract"]:
            serve("extract", {f"extract.{kind}": extract(kind) for kind in ("pdf", "arxiv_html", "html")})
        case ["support", name, directory]:
            from .support import Checker

            checker = Checker(name, Path(directory))
            serve("support", {"support.minicheck": checker.answer}, checker.identity())
        case _:
            sys.exit(__doc__)


if __name__ == "__main__":
    main(sys.argv[1:])

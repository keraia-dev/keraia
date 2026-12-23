# SPDX-License-Identifier: Apache-2.0
"""Paths and small helpers of the tests."""

import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
CONFORMANCE = ROOT / "conformance"
sys.path.insert(0, str(HERE.parent))


def vectors(name: str) -> dict:
    return json.loads((CONFORMANCE / "vectors" / f"{name}.json").read_text(encoding="utf-8"))

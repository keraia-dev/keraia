# SPDX-License-Identifier: AGPL-3.0-only
"""A local checker: how likely is it that the document supports the claim (spec 9.2).

It returns a probability, never a verdict: the thresholds are policy and differ between models.
Every pair is scored alone, without padding, so a score depends on the pair and the weights and not
on what else was asked, and a third party can compute it again.
"""

import re
from pathlib import Path
from typing import Any

from .models import verify
from .rpc import UNSUPPORTED, Failure

MAX_TOKENS = 2048
CHUNK_WORDS = 550
"""The authors of the model cut longer documents at sentences and take the best chunk."""
THREADS = 6


class Checker:
    def __init__(self, name: str, directory: Path):
        self.name = name
        self.model = verify(name, directory)
        import tokenizers
        import torch
        from transformers import DebertaV2ForSequenceClassification

        torch.set_num_threads(min(THREADS, torch.get_num_threads()))
        torch.set_grad_enabled(False)
        # Named classes instead of Auto*: nothing in the files decides which code runs.
        self.network = DebertaV2ForSequenceClassification.from_pretrained(
            directory, local_files_only=True, trust_remote_code=False, use_safetensors=True, dtype=torch.float32, num_labels=2
        ).eval()
        self.tokenizer = tokenizers.Tokenizer.from_file(str(directory / "tokenizer.json"))
        self.tokenizer.no_truncation()
        # A document that contains "[SEP]" has five characters there, not the end of the document.
        self.tokenizer.encode_special_tokens = True

    def identity(self) -> list[dict[str, str]]:
        return [{"model": self.name, "revision": self.model.revision, "weights": f"sha256:{self.model.files[self.model.weights]}"}]

    def answer(self, params: dict[str, Any]) -> dict[str, Any]:
        return {"items": [{"id": item["id"], "score": f"{self.score(item['claim'], item['document']):.4f}"} for item in params["items"]]}

    def score(self, claim: str, document: str) -> float:
        return max(self._score_chunk(claim, chunk) for chunk in chunks(document))

    def _score_chunk(self, claim: str, chunk: str) -> float:
        import torch

        ids = self.tokenizer.encode(self.model.template.format(document=chunk, claim=claim)).ids
        if len(ids) > MAX_TOKENS:
            raise Failure(UNSUPPORTED, "the claim is too long for this model")
        logits = self.network(input_ids=torch.tensor([ids]), attention_mask=torch.ones(1, len(ids), dtype=torch.long)).logits
        return float(torch.softmax(logits.double(), dim=-1)[0, 1])


def chunks(document: str) -> list[str]:
    result: list[list[str]] = [[]]
    for sentence in re.split(r"(?<=[.!?])\s+|\n+", document):
        words = sentence.split()
        while words:
            room = CHUNK_WORDS - len(result[-1])
            if len(words) <= room or not result[-1]:
                result[-1] += words[:CHUNK_WORDS]
                words = words[CHUNK_WORDS:]
            if words:
                result.append([])
    return [" ".join(words) for words in result if words] or [""]

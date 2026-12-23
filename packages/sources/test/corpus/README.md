# Cases for check-bib

| File | What it is |
|---|---|
| `genuine.bib` | Real works, with what makes each one hard in the field `group` |
| `retracted.bib`, `invented.bib` | Works that were withdrawn, and works that do not exist |
| `cases.jsonl` | One entry per line with its truth. Corruptions are derived from the genuine entries by `scripts/build-corpus.ts`. `sha256` pins the line |
| `responses.jsonl` | What the registries answered on 2026-12-23, one line per question, recorded by `scripts/record.ts`. It holds every question that comes up when one registry is down, all but one, or all of them. Fields that no check reads (abstracts, affiliations, reference lists) are left out |
| `expected.json` | The results, written by `scripts/evaluate.ts --pin`. A change of the rules shows here entry by entry |
| `hallmark-1/`, `hallmark-2/` | 60 entries each of `data/v1.2/test_public.jsonl` of [HALLMARK](https://github.com/rpatrik96/hallmark) at commit 848b453, MIT License, see `LICENSE-HALLMARK`. `scripts/sample-hallmark.ts` chose them by hash |
| `fields/` | 60 entries of the bibliographies in the documentation of MNE-Python, Nilearn, OpenMM, Scanpy and PlasmaPy, chosen by hash, and 40 wrong ones made from them: another author, one more author, another year, another title, another DOI, a dead DOI, authors of another work, an invented title |

Rules may be tuned on the development set. The samples are for measuring: whoever changes a rule because of one has to draw a new one. That happened once. In the first run on the first sample one genuine entry of 19 was called wrong, a preprint that had another title when it was published; the rule was changed, and the second sample was drawn.

HALLMARK also counts entries as wrong that `check-bib` passes with a flag: a venue that does not fit, a shortened list of authors, a preprint cited under the venue of its publication. Its recall is therefore reported per kind.

The recorded answers hold bibliographic metadata only.

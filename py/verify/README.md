<!-- SPDX-License-Identifier: CC-BY-4.0 -->
# keraia-verify

A second verifier for the audit bundles of Keraia, in Python and with nothing but its standard library. It was written from the [description of the format](../../docs/bundle-format.md), the schemas in `schema/`, `packages/schema/EVENTS.md` and `conformance/`, without a look at the code of the kernel. Two programs that agree and share no code are a better reason to believe a bundle than one program that agrees with itself.

```sh
python3 py/verify bundle.zip                    # an archive, or the folder in it
python3 py/verify --json bundle.zip             # schema/entities/VerifyReport.json
python3 py/verify --input refs.bib bundle.zip   # is this the file that was checked?
python3 py/verify --copy papers/ bundle.zip     # own copies of texts that the bundle may not carry
python3 py/verify/pack.py keraia-verify.pyz     # everything in one file, to pass on with a bundle
```

It needs Python 3.12 or newer, no network, no model and no installation, writes nothing, and runs nothing from the bundle.

| Exit code | Meaning |
|---|---|
| 0 | Everything was checked and agrees. |
| 1 | Something is broken. |
| 2 | Nothing is broken, and something was not checked. The answer says what. |
| 3 | No verdict: the bundle cannot be read, comes from a newer version, or the program failed. |

## What it does not do

- **It cannot make `report.html` again.** The format describes `report@1` and does not print its text. The verifier checks what every report must have, must not have and must say, and calls the rest `other_renderer`. So a correct bundle ends with 2 and never with 0.
- It has no parser for bibliographies: with `--input` it compares the hash of the file (`parser_missing`).
- It does not ask registries again. `--online` is refused.
- It does not take texts out of PDF files. `--copy` accepts files whose hash is that of a missing blob.
- The words of `guarantees@1` are not in the format either. It checks their hash, their identifiers and their kinds.

What no verifier can see stands in section 14 of the format, and next to every answer.

## Differences from the kernel

A finding of one verifier that the other does not have is a defect of a program or of the format. Please report it with the bundle, or with its `head.json` and the finding if the bundle must stay private.

## Tests

```sh
cd py/verify && python3 -m unittest discover -s tests -t tests
```

`tests/material.py` makes correct bundles of every profile from the published ledger, and `tests/damage.py` does every case of `conformance/damage.json` to them. The promises are in [LAWS.md](LAWS.md).

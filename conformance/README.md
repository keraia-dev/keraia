# Conformance of audit bundles

Data for whoever writes a verifier for [audit bundles](../docs/bundle-format.md), in any language. Nothing here is code, and nothing needs Keraia. Everything is JSON in UTF-8, except two LaTeX styles; characters that an editor could change or hide are written as `\u` escapes.

## Tables

`tables/` holds what a language or its library would otherwise decide for you.

| File | Content |
|---|---|
| `unicode.json` | code points of the classes that the rules use, in Unicode 17.0 |
| `fold.json` | the table `fold` of Annex A |
| `latex.json` | characters and their LaTeX commands, `unicode-latex@1` |
| `constants.json` | words, lists and patterns that the annexes name as `module.NAME` |
| `keraia-review.sty`, `keraia-unicode.sty` | the two constant files of a build |

Ranges are written as `41-5A 61-7A AA`: hexadecimal numbers, both ends included.

## Vectors

`vectors/` holds inputs with their results. Each file says in `about` how to read it.

| File | Section |
|---|---|
| `jcs.json` | 1: canonical JSON, and what has none |
| `container.json` | 2, 3: a bag and its archive, byte for byte |
| `chain.json` | 5: hashes, stubs, commands, counts, and forged chains with the line that has to be refused |
| `blobs.json` | 7.1: names and salts |
| `statistics.json` | 8.6, 8.7: samples, intervals, bounds |
| `places.json` | A.1, A.2, A.5: whitespace, offsets, anchors, values |
| `lines.json` | A.3: the grammar `cm@1` |
| `numbers.json` | A.4: numbers and units |
| `linters.json` | A.6 |
| `segments.json` | A.7: fragments |
| `sentences.json` | A.5: which ranges of a text are whole sentences |
| `labels.json` | A.10: the function `label@1` |
| `registries.json` | Annex B |
| `document.json` | Annex A and C together: a whole ledger from the first event to a build |
| `origins.json` | A.8, D-NUM-RUN: a ledger with commands and files in `work/`, and where the numbers of statements come from |

## The corpus of damage

`damage.json` lists kinds of damage and forgery, each with an ID that never changes its meaning. Its schema is `schema/entities/DamageCorpus.json`.

- `profiles`: which correct bundles the change is made to, one after the other.
- `change`: what to do. The case `ARC-…` work on the bytes of the archive or, where it says so, on the unpacked folder; all others on the folder, which may then be packed again by section 2.
- `sealed`: what the forger puts right afterwards. `nothing`; `manifests`: the tag files and `ledger/head.json` only where the change says so; `files`: also `head.json`, all derived files, the description, `excluded.jsonl` and the report; `chain`: also `seq`, `prev` and `hash` of every event from the change on, and every reference by hash; `history`: also every result, label, build, count and signature that follows from the change.
- `expect`: the exit code of a verifier without options and without a network. With `step` and `code` the finding that has to be among its findings; others may stand next to it.
- `noticedBy`: for a change that passes, what notices it: an earlier digest or head, `--input`, `--online`, own copies of the sources, or a person. An empty list: it is no damage, and the finding only has to be told.

The exit code is that for a bundle which a verifier answers with 0 before the change. If it answers 2, because texts may not be included, a case with 0 gives 2 as well.

The cases `LIMIT-…` and every other one that expects 0 are as important as the rest. They are what a passed check does **not** say, and a verifier has to print the limits next to its success.

## Changing it

`tables/` and `vectors/` are made by the kernel, and `node packages/audit/scripts/conformance.ts` writes them again. A test compares them with what the kernel computes now. **If a file changes, a published result has changed**: then an algorithm needs a new version, or the change is a mistake. New vectors may always be added. `damage.json` is written by hand.

# Protocol: check-bib against the tools people use today

Fixed on 2026-12-23, before any tool saw any reference of the sample. Every run records the SHA-256 of this file and of the sample. A later change of either makes a new benchmark with a new name; it does not repair this one.

## 1. Question

Given a BibTeX file and no paid key, how many wrong references does each tool find, how many genuine ones does it call wrong, how often does it leave the answer open, and what does that cost in time and requests?

## 2. References

| File | Version | License | SHA-256 |
|---|---|---|---|
| Badalova and Mayr, Manual Reference Verification Dataset | 1.3.0, doi:10.5281/zenodo.24762550 | CC BY 4.0 | `27e9e9da5a729fb78484f8848dab8dc4a2b20d8ec0a953a44067e5ab57285da8` |
| The same references as BibTeX | paper-preflight, `evals/badalova_mayr.bib` at 9e151c7 | MIT | `89bbc129aa9e7158743855cb0fb67f261635ce83d92263c01a837c2aa76e30af` |
| HALLMARK, `data/v1.2/test_public.jsonl` | 1.2.5, commit 848b453 | MIT | `40bbd388e362e68e2b72d092adaa5ac3cbe20c7d838abbde29dc0c4288ea79c8` |

- Badalova and Mayr give references as text. The BibTeX comes from the authors of paper-preflight, so not from us. A comparison word by word found nothing invented and nothing lost except boilerplate ("eds.", "visited on", ISSN). Labels are those of version 1.3.0.
- HALLMARK's field `url` is dropped, because it stands mostly on genuine entries. HALLMARK's own blind view drops it too.
- **Overlap.** A reference is left out if its key, DOI, arXiv ID or title (four of five words in common) occurs in `packages/sources/test/corpus`, the set on which the rules of check-bib were tuned and measured, or if its title or DOI stands in the code or in another test of check-bib. `data/left-out.json` names each one.
- **Sample.** All other references of Badalova and Mayr. Of HALLMARK 60 genuine entries and 5 of each of its 14 kinds of error, taken in the order of `sha256("check-bib benchmark 1 draw <key>")`, no work twice. Together 232: 127 genuine, 105 wrong.
- `data/sample.jsonl` has SHA-256 `8198c31f9be0601839c56d3bb5864c9492d0936ea32dcf2d80bb68dbcd7ae907`. It is cut into 8 bibliographies of about 29 references, again by hash.

Both sets are public. HALLMARK's errors are mostly synthetic, its genuine entries are clean records of computer science, and it counts a wrong venue, a shortened list of authors and a preprint cited under a venue as hallucinations. Badalova and Mayr have three documents, chosen because they contain problems. Neither says how often references are wrong in real papers.

## 3. Tools

| Tool | Version | Called with |
|---|---|---|
| check-bib | this repository, hash of the sources in every `meta.json` | the library call behind the command, empty caches |
| paper-preflight | 1.0.0 | `check --format json --fail-on never --details` |
| hallucinator | 0.2.6 | `check --no-searxng` |
| citegate | 0.3.0 | `--workers 1`; bibliographies 1 to 4 only |
| refchecker | 3.1.23 | `--disable-parallel`, without a language model; bibliographies 1 and 2 only |

- No keys, no email address, no local databases, empty caches, default settings except as listed. One worker where a tool would otherwise ask Crossref for several searches at once, which Crossref refuses to anonymous users.
- citegate and refchecker get a part of the sample, to spare the registries. In a trial citegate needed six requests per reference and 18 seconds, most of it Crossref searches; refchecker needed 17 requests and 33 seconds, half of them refused by Semantic Scholar and sent again. The part follows from the hashes like the rest, and every comparison of two tools uses only what both got.
- bibtex-updater 1.12.0 was tried on ten references of the development set and is not included. When the free daily budget of OpenAlex is spent, it waits about four minutes on every reference. A plain install also fails today: it needs `bibtexparser<2`.
- check-hallucinations 0.24.0 is not included: it relies on Semantic Scholar, which mostly refuses anonymous users.
- Adapters were written and tried on entries of the development set only.

What a tool says becomes one of four outcomes:

| Tool | `wrong` | `remark` | `undecided` | `fine` |
|---|---|---|---|---|
| check-bib | verdict `fail` | `pass` with a flag that names a difference: title, year, authors, venue | `inconclusive` | `pass` without such a flag |
| paper-preflight | a warning or error of REF001-003, REF010-014, REF020 | the same rules at level info | `cannot_determine` | the rest |
| hallucinator | `not_found`, `mismatch` | verified, but the DOI does not resolve | `inconclusive`, `skipped` | `verified` |
| citegate | `not-found`, `mismatch` | - | `error`, `unverifiable` | `verified` |
| refchecker | an error, or "likely hallucinated" | a warning | `unverified` | the rest |

- News about a real work is no error of the reference, for any tool: retracted, corrected, published since, a missing DOI, an identifier in the wrong field. Neither set has labels for it.
- A reference that a tool does not mention is `undecided`.
- For the first two rows the mapping follows what the authors of the tool call an issue in their own evaluation.

## 4. Runs

1. One tool at a time, one bibliography at a time. For every next bibliography another tool goes first, so that the state of the registries favours nobody.
2. The programs in Python run with `shim/sitecustomize.py`. It counts requests and holds a tool to the pace that the registries publish. hallucinator asks arXiv about three times faster than arXiv allows and has no setting for it, so it runs behind `src/throttle.ts`; its requests are counted from its log, which gives a lower bound.
3. OpenAlex gives each network address $0.10 a day, about 100 searches, and other people may use the same address. The remaining budget is recorded before every call.
4. A call that ends without a report, or takes longer than 45 minutes, is repeated once. Both attempts are kept and reported. After that its references are `undecided`.
5. The rules of check-bib are being changed by other people while the run starts. It runs from one copy of the repository, made at the first moment when all tests of its two packages pass. What the other tools have been given by then is made up for right after. Whoever works on the rules sees no result before the copy is made, and the copy does not change.

## 5. Measures

Shares are given for each tool and each data set, never for both sets together:

- **found**: wrong references that the tool calls wrong; **missed**: wrong references that it passes; **undecided**, separately for wrong and genuine references;
- **false alarms** per 100 genuine references;
- all of this per kind of error;
- seconds and requests per reference, and how many requests were refused.

Shares have 95% Wilson intervals. Two tools are compared on all references that both got, of both sets, with an exact McNemar test. With these numbers a difference of a few references is noise, and for one kind of error (5 references) the numbers are only a pointer.

The main reading counts `wrong` alone. Two more are shown for every tool: `wrong` or `remark`, and everything except `fine`. The third is how Badalova and Mayr count, and only it may be compared with the results they published.

False alarms on genuine references are the main measure: a tool that accuses correct references is switched off.

## 6. Disagreements and wrong labels

Every reference on which at least one tool contradicts the label in the main reading is looked at by itself: genuine and called wrong, or wrong and passed. The reviewer opens the record of the registry or the publisher and writes down the URL and one sentence. The label is called wrong only if the record contradicts it plainly:

- `genuine`, but a title, an author, a year, a venue or an identifier of the reference contradicts every form in which the work was published;
- `wrong`, but every field agrees with a form in which the work was published.

What the reviewer cannot settle stays as labelled and is marked `open`. The reviewer is a language model with access to the registries, not a person, and says so in the results.

The first table always uses the labels as published. A second one uses the reviewed labels. Wrong labels are listed so that the authors of the sets can check them.

## 7. After the run

- Mistakes in an adapter or in the runner may be corrected if the raw output of the tool shows them. Each correction is listed under "Deviations" in the results with its effect.
- The sample is spent for tuning: whoever changes a rule of check-bib because of a result here has to say so and draw a new sample before claiming an improvement.

## 8. What is known beforehand

- check-bib passes wrong venues, shortened lists of authors and preprints cited under a venue, with a flag. It will miss them in the main reading.
- paper-preflight was developed with Badalova and Mayr at hand and with HALLMARK's `dev_public`. bibtex-updater and HALLMARK have the same author. The rules of check-bib were tuned on 126 entries of our own and measured on 120 entries of HALLMARK `test_public`, which are left out here; the kinds of error are the same.
- "Hall of Hallucinations" (veruscite.com) is not used. Its terms forbid automated access, it has no license, it lists only references that one commercial tool rejected, and so it can show neither false alarms nor mistakes of that tool.

<!-- Written by eval/scripts/report.ts from outcomes.jsonl, runs.json and review.jsonl. Do not edit. -->

# Results of 2026-12-23

Runs from 2026-12-23T11:57:51.066Z to 2026-12-23T14:26:31.418Z. Protocol `94ac34c15f8ff7da19aeb4d3aaffc60d8f643c6c85d9a304d8873d9028d34d7c`, sample `8198c31f9be0601839c56d3bb5864c9492d0936ea32dcf2d80bb68dbcd7ae907`, code of check-bib `5d4020a3cecbb9b477f56cec87953ec79c0a8d8c19bc6a4814c6f742cc967f05`. 232 references. Shares are given with 95% Wilson intervals.

## Main reading: the tool says that the reference is wrong

Labels as published.

**Badalova and Mayr**

| Tool | Found, % | Missed | Undecided | False alarms per 100 genuine | Genuine undecided | Precision, % |
| --- | --- | --- | --- | --- | --- | --- |
| check-bib | 68.6 [52.0, 81.4] (24/35) | 4/35 | 7/35 | 3.0 [0.8, 10.2] (2/67) | 11/67 | 92.3 [75.9, 97.9] (24/26) |
| hallucinator | 5.7 [1.6, 18.6] (2/35) | 4/35 | 29/35 | 1.5 [0.3, 8.0] (1/67) | 23/67 | 66.7 [20.8, 93.9] (2/3) |
| paper-preflight | 74.3 [57.9, 85.8] (26/35) | 0/35 | 9/35 | 3.0 [0.8, 10.2] (2/67) | 9/67 | 92.9 [77.4, 98.0] (26/28) |
| citegate | 64.7 [41.3, 82.7] (11/17) | 3/17 | 3/17 | 13.8 [5.5, 30.6] (4/29) | 13/29 | 73.3 [48.0, 89.1] (11/15) |
| refchecker | 40.0 [11.8, 76.9] (2/5) | 0/5 | 3/5 | 0.0 [0.0, 25.9] (0/11) | 0/11 | 100.0 [34.2, 100.0] (2/2) |

**HALLMARK**

| Tool | Found, % | Missed | Undecided | False alarms per 100 genuine | Genuine undecided | Precision, % |
| --- | --- | --- | --- | --- | --- | --- |
| check-bib | 54.3 [42.7, 65.4] (38/70) | 30/70 | 2/70 | 0.0 [0.0, 6.0] (0/60) | 6/60 | 100.0 [90.8, 100.0] (38/38) |
| hallucinator | 34.3 [24.2, 46.0] (24/70) | 17/70 | 29/70 | 13.3 [6.9, 24.2] (8/60) | 12/60 | 75.0 [57.9, 86.7] (24/32) |
| paper-preflight | 91.4 [82.5, 96.0] (64/70) | 3/70 | 3/70 | 1.7 [0.3, 8.9] (1/60) | 0/60 | 98.5 [91.8, 99.7] (64/65) |
| citegate | 73.7 [58.0, 85.0] (28/38) | 10/38 | 0/38 | 37.5 [22.9, 54.7] (12/32) | 0/32 | 70.0 [54.6, 81.9] (28/40) |
| refchecker | 47.6 [28.3, 67.6] (10/21) | 7/21 | 4/21 | 0.0 [0.0, 15.5] (0/21) | 1/21 | 100.0 [72.2, 100.0] (10/10) |

After the review of every disagreement (68 references; 65 labels right, 2 wrong, 1 open):

**Badalova and Mayr**

| Tool | Found, % | Missed | Undecided | False alarms per 100 genuine | Genuine undecided | Precision, % |
| --- | --- | --- | --- | --- | --- | --- |
| check-bib | 67.6 [51.5, 80.4] (25/37) | 5/37 | 7/37 | 1.5 [0.3, 8.2] (1/65) | 11/65 | 96.2 [81.1, 99.3] (25/26) |
| hallucinator | 5.4 [1.5, 17.7] (2/37) | 6/37 | 29/37 | 1.5 [0.3, 8.2] (1/65) | 23/65 | 66.7 [20.8, 93.9] (2/3) |
| paper-preflight | 73.0 [57.0, 84.6] (27/37) | 1/37 | 9/37 | 1.5 [0.3, 8.2] (1/65) | 9/65 | 96.4 [82.3, 99.4] (27/28) |
| citegate | 66.7 [43.7, 83.7] (12/18) | 3/18 | 3/18 | 10.7 [3.7, 27.2] (3/28) | 13/28 | 80.0 [54.8, 93.0] (12/15) |
| refchecker | 33.3 [9.7, 70.0] (2/6) | 1/6 | 3/6 | 0.0 [0.0, 27.8] (0/10) | 0/10 | 100.0 [34.2, 100.0] (2/2) |

**HALLMARK**

| Tool | Found, % | Missed | Undecided | False alarms per 100 genuine | Genuine undecided | Precision, % |
| --- | --- | --- | --- | --- | --- | --- |
| check-bib | 54.3 [42.7, 65.4] (38/70) | 30/70 | 2/70 | 0.0 [0.0, 6.0] (0/60) | 6/60 | 100.0 [90.8, 100.0] (38/38) |
| hallucinator | 34.3 [24.2, 46.0] (24/70) | 17/70 | 29/70 | 13.3 [6.9, 24.2] (8/60) | 12/60 | 75.0 [57.9, 86.7] (24/32) |
| paper-preflight | 91.4 [82.5, 96.0] (64/70) | 3/70 | 3/70 | 1.7 [0.3, 8.9] (1/60) | 0/60 | 98.5 [91.8, 99.7] (64/65) |
| citegate | 73.7 [58.0, 85.0] (28/38) | 10/38 | 0/38 | 37.5 [22.9, 54.7] (12/32) | 0/32 | 70.0 [54.6, 81.9] (28/40) |
| refchecker | 47.6 [28.3, 67.6] (10/21) | 7/21 | 4/21 | 0.0 [0.0, 15.5] (0/21) | 1/21 | 100.0 [72.2, 100.0] (10/10) |

## Per kind of error

Says wrong / remark / undecided / clean pass. On genuine references the first number is false alarms.

| Kind | check-bib | hallucinator | paper-preflight | citegate | refchecker |
| --- | --- | --- | --- | --- | --- |
| Badalova and Mayr: problematic | 24 / 4 / 7 / 0 | 2 / 0 / 29 / 4 | 26 / 0 / 9 / 0 | 11 / 0 / 3 / 3 | 2 / 0 / 3 / 0 |
| HALLMARK: arxiv_version_mismatch | 1 / 4 / 0 / 0 | 1 / 0 / 2 / 2 | 5 / 0 / 0 / 0 | 1 / 0 / 0 / 1 | - |
| HALLMARK: chimeric_title | 4 / 0 / 1 / 0 | 0 / 0 / 5 / 0 | 5 / 0 / 0 / 0 | 2 / 0 / 0 / 0 | 1 / 0 / 0 / 0 |
| HALLMARK: fabricated_doi | 5 / 0 / 0 / 0 | 4 / 0 / 1 / 0 | 5 / 0 / 0 / 0 | 2 / 0 / 0 / 0 | 0 / 0 / 0 / 1 |
| HALLMARK: future_date | 0 / 5 / 0 / 0 | 2 / 0 / 1 / 2 | 5 / 0 / 0 / 0 | 2 / 0 / 0 / 0 | 0 / 2 / 0 / 0 |
| HALLMARK: hybrid_fabrication | 5 / 0 / 0 / 0 | 1 / 0 / 4 / 0 | 5 / 0 / 0 / 0 | 3 / 0 / 0 / 0 | - |
| HALLMARK: merged_citation | 4 / 0 / 1 / 0 | 3 / 0 / 2 / 0 | 4 / 0 / 1 / 0 | 4 / 0 / 0 / 1 | 2 / 0 / 0 / 0 |
| HALLMARK: near_miss_title | 4 / 0 / 0 / 1 | 0 / 0 / 4 / 1 | 4 / 0 / 0 / 1 | 1 / 0 / 0 / 0 | 1 / 0 / 0 / 0 |
| HALLMARK: nonexistent_venue | 0 / 5 / 0 / 0 | 1 / 0 / 0 / 4 | 4 / 0 / 0 / 1 | 0 / 0 / 0 / 3 | 0 / 0 / 0 / 1 |
| HALLMARK: partial_author_list | 0 / 5 / 0 / 0 | 1 / 0 / 2 / 2 | 4 / 1 / 0 / 0 | 1 / 0 / 0 / 1 | 0 / 0 / 1 / 0 |
| HALLMARK: placeholder_authors | 5 / 0 / 0 / 0 | 4 / 0 / 1 / 0 | 4 / 0 / 1 / 0 | 5 / 0 / 0 / 0 | 3 / 0 / 1 / 0 |
| HALLMARK: plausible_fabrication | 5 / 0 / 0 / 0 | 0 / 0 / 5 / 0 | 5 / 0 / 0 / 0 | 2 / 0 / 0 / 0 | 0 / 0 / 2 / 0 |
| HALLMARK: preprint_as_published | 0 / 5 / 0 / 0 | 1 / 0 / 0 / 4 | 5 / 0 / 0 / 0 | 1 / 0 / 0 / 1 | 0 / 2 / 0 / 0 |
| HALLMARK: swapped_authors | 5 / 0 / 0 / 0 | 3 / 0 / 2 / 0 | 5 / 0 / 0 / 0 | 3 / 0 / 0 / 1 | 3 / 0 / 0 / 0 |
| HALLMARK: wrong_venue | 0 / 5 / 0 / 0 | 3 / 0 / 0 / 2 | 4 / 0 / 1 / 0 | 1 / 0 / 0 / 2 | 0 / 1 / 0 / 0 |
| Badalova and Mayr: genuine | 2 / 5 / 11 / 49 | 1 / 0 / 23 / 43 | 2 / 2 / 9 / 54 | 4 / 0 / 13 / 12 | 0 / 4 / 0 / 7 |
| HALLMARK: genuine | 0 / 3 / 6 / 51 | 8 / 0 / 12 / 40 | 1 / 0 / 0 / 59 | 12 / 0 / 0 / 20 | 0 / 2 / 1 / 18 |

## The two other readings

### Wrong or a remark

**Badalova and Mayr**

| Tool | Found, % | Missed | Undecided | False alarms per 100 genuine | Genuine undecided | Precision, % |
| --- | --- | --- | --- | --- | --- | --- |
| check-bib | 80.0 [64.1, 90.0] (28/35) | 0/35 | 7/35 | 10.4 [5.2, 20.0] (7/67) | 11/67 | 80.0 [64.1, 90.0] (28/35) |
| hallucinator | 5.7 [1.6, 18.6] (2/35) | 4/35 | 29/35 | 1.5 [0.3, 8.0] (1/67) | 23/67 | 66.7 [20.8, 93.9] (2/3) |
| paper-preflight | 74.3 [57.9, 85.8] (26/35) | 0/35 | 9/35 | 6.0 [2.3, 14.4] (4/67) | 9/67 | 86.7 [70.3, 94.7] (26/30) |
| citegate | 64.7 [41.3, 82.7] (11/17) | 3/17 | 3/17 | 13.8 [5.5, 30.6] (4/29) | 13/29 | 73.3 [48.0, 89.1] (11/15) |
| refchecker | 40.0 [11.8, 76.9] (2/5) | 0/5 | 3/5 | 36.4 [15.2, 64.6] (4/11) | 0/11 | 33.3 [9.7, 70.0] (2/6) |

**HALLMARK**

| Tool | Found, % | Missed | Undecided | False alarms per 100 genuine | Genuine undecided | Precision, % |
| --- | --- | --- | --- | --- | --- | --- |
| check-bib | 95.7 [88.1, 98.5] (67/70) | 1/70 | 2/70 | 5.0 [1.7, 13.7] (3/60) | 6/60 | 95.7 [88.1, 98.5] (67/70) |
| hallucinator | 34.3 [24.2, 46.0] (24/70) | 17/70 | 29/70 | 13.3 [6.9, 24.2] (8/60) | 12/60 | 75.0 [57.9, 86.7] (24/32) |
| paper-preflight | 92.9 [84.3, 96.9] (65/70) | 2/70 | 3/70 | 1.7 [0.3, 8.9] (1/60) | 0/60 | 98.5 [91.9, 99.7] (65/66) |
| citegate | 73.7 [58.0, 85.0] (28/38) | 10/38 | 0/38 | 37.5 [22.9, 54.7] (12/32) | 0/32 | 70.0 [54.6, 81.9] (28/40) |
| refchecker | 71.4 [50.0, 86.2] (15/21) | 2/21 | 4/21 | 9.5 [2.7, 28.9] (2/21) | 1/21 | 88.2 [65.7, 96.7] (15/17) |

### Anything but a clean pass

**Badalova and Mayr**

| Tool | Found, % | Missed | Undecided | False alarms per 100 genuine | Genuine undecided | Precision, % |
| --- | --- | --- | --- | --- | --- | --- |
| check-bib | 100.0 [90.1, 100.0] (35/35) | 0/35 | 0/35 | 26.9 [17.7, 38.5] (18/67) | 0/67 | 66.0 [52.6, 77.3] (35/53) |
| hallucinator | 88.6 [74.0, 95.5] (31/35) | 4/35 | 0/35 | 35.8 [25.4, 47.8] (24/67) | 0/67 | 56.4 [43.3, 68.6] (31/55) |
| paper-preflight | 100.0 [90.1, 100.0] (35/35) | 0/35 | 0/35 | 19.4 [11.7, 30.4] (13/67) | 0/67 | 72.9 [59.0, 83.4] (35/48) |
| citegate | 82.4 [59.0, 93.8] (14/17) | 3/17 | 0/17 | 58.6 [40.7, 74.5] (17/29) | 0/29 | 45.2 [29.2, 62.2] (14/31) |
| refchecker | 100.0 [56.6, 100.0] (5/5) | 0/5 | 0/5 | 36.4 [15.2, 64.6] (4/11) | 0/11 | 55.6 [26.7, 81.1] (5/9) |

**HALLMARK**

| Tool | Found, % | Missed | Undecided | False alarms per 100 genuine | Genuine undecided | Precision, % |
| --- | --- | --- | --- | --- | --- | --- |
| check-bib | 98.6 [92.3, 99.7] (69/70) | 1/70 | 0/70 | 15.0 [8.1, 26.1] (9/60) | 0/60 | 88.5 [79.5, 93.8] (69/78) |
| hallucinator | 75.7 [64.5, 84.2] (53/70) | 17/70 | 0/70 | 33.3 [22.7, 45.9] (20/60) | 0/60 | 72.6 [61.4, 81.5] (53/73) |
| paper-preflight | 97.1 [90.2, 99.2] (68/70) | 2/70 | 0/70 | 1.7 [0.3, 8.9] (1/60) | 0/60 | 98.6 [92.2, 99.7] (68/69) |
| citegate | 73.7 [58.0, 85.0] (28/38) | 10/38 | 0/38 | 37.5 [22.9, 54.7] (12/32) | 0/32 | 70.0 [54.6, 81.9] (28/40) |
| refchecker | 90.5 [71.1, 97.3] (19/21) | 2/21 | 0/21 | 14.3 [5.0, 34.6] (3/21) | 0/21 | 86.4 [66.7, 95.3] (19/22) |

## Same references, two tools

How many references only one of the two judged rightly in the main reading, with the exact McNemar test. Both sets together.

Labels as published:

| check-bib against | Wrong references: only check-bib / only the other | p | Genuine references: only check-bib right / only the other | p |
| --- | --- | --- | --- | --- |
| hallucinator | 46 / 10 | < 0.001 | 9 / 2 | 0.065 |
| paper-preflight | 6 / 34 | < 0.001 | 2 / 1 | 1.000 |
| citegate | 5 / 10 | 0.302 | 16 / 0 | < 0.001 |
| refchecker | 7 / 1 | 0.070 | 0 / 0 | 1.000 |

Reviewed labels:

| check-bib against | Wrong references: only check-bib / only the other | p | Genuine references: only check-bib right / only the other | p |
| --- | --- | --- | --- | --- |
| hallucinator | 47 / 10 | < 0.001 | 9 / 1 | 0.021 |
| paper-preflight | 6 / 34 | < 0.001 | 2 / 1 | 1.000 |
| citegate | 5 / 11 | 0.210 | 15 / 0 | < 0.001 |
| refchecker | 7 / 1 | 0.070 | 0 / 0 | 1.000 |

## Time and requests

| Tool | References | Seconds per reference | Requests per reference | refused or failed | Hosts, most asked first |
| --- | --- | --- | --- | --- | --- |
| check-bib | 232 | 6.8 | 4.3 | 2.3% | api.openalex.org 470 (1), api.dblp.org 247, api.crossref.org 152 (10), api.datacite.org 62 (12), doi.org 33, oaipmh.arxiv.org 21, export.arxiv.org 7 |
| hallucinator | 232 | 16.5 | at least 6.9 | 35.8% | ACL Anthology 224, PubMed 218 (218), Europe PMC 211 (4), Open Library 209, DBLP 209 (209), arXiv 190 (17), CrossRef 139 (22), Semantic Scholar 110 (99) |
| paper-preflight | 232 | 4.5 | 1.0 | 4.5% | api.crossref.org 130 (5), sparql.dblp.org 51, doi.org 25, export.arxiv.org 13, api.openalex.org 10 (3), api.datacite.org 9 (2), api.github.com 2, sites.google.com 1 |
| citegate | 116 | 12.0 | 4.1 | 47.6% | api.openalex.org 205 (115), api.crossref.org 162 (3), dblp.org 108 (108) |
| refchecker | 58 | 23.5 | 13.5 | 61.3% | api.semanticscholar.org 426 (378), arxiv.org 88, api.crossref.org 59 (2), api.openalex.org 51 (51), dblp.org 50 (50), query.wikidata.org 39, export.arxiv.org 19, aclanthology.org 17 |

## Next to the published results of Badalova and Mayr

Everything except a clean pass counts, as in the study. The tools of the study ran in summer and autumn 2026, on the references as text, some with keys or language models. Only the references of this sample.

| Tool | Found, % | False alarms per 100 genuine | Precision, % |
| --- | --- | --- | --- |
| check-bib, this run | 100.0 [90.1, 100.0] (35/35) | 26.9 [17.7, 38.5] (18/67) | 66.0 [52.6, 77.3] (35/53) |
| hallucinator, this run | 88.6 [74.0, 95.5] (31/35) | 35.8 [25.4, 47.8] (24/67) | 56.4 [43.3, 68.6] (31/55) |
| paper-preflight, this run | 100.0 [90.1, 100.0] (35/35) | 19.4 [11.7, 30.4] (13/67) | 72.9 [59.0, 83.4] (35/48) |
| citegate, this run | 82.4 [59.0, 93.8] (14/17) | 58.6 [40.7, 74.5] (17/29) | 45.2 [29.2, 62.2] (14/31) |
| refchecker, this run | 100.0 [56.6, 100.0] (5/5) | 36.4 [15.2, 64.6] (4/11) | 55.6 [26.7, 81.1] (5/9) |
| bibcheck, as published | 42.9 [28.0, 59.1] (15/35) | 25.4 [16.5, 36.9] (17/67) | 46.9 [30.9, 63.6] (15/32) |
| checkifexist, as published | 88.6 [74.0, 95.5] (31/35) | 50.7 [39.1, 62.3] (34/67) | 47.7 [36.0, 59.6] (31/65) |
| hallucinator, as published | 82.9 [67.3, 91.9] (29/35) | 38.8 [28.0, 50.8] (26/67) | 52.7 [39.8, 65.3] (29/55) |
| hallucitechecker, as published | 51.4 [35.6, 67.0] (18/35) | 29.9 [20.2, 41.7] (20/67) | 47.4 [32.5, 62.7] (18/38) |
| halref, as published | 74.3 [57.9, 85.8] (26/35) | 73.1 [61.5, 82.3] (49/67) | 34.7 [24.9, 45.9] (26/75) |
| refchecker, as published | 97.1 [85.5, 99.5] (34/35) | 49.3 [37.7, 60.9] (33/67) | 50.7 [39.1, 62.3] (34/67) |

## Wrong labels in the data

- `p3r33` (Badalova and Mayr, labelled genuine): The DOI is written 0.18653/v1/2024.acl-long.276 and leads nowhere: no DOI begins with "0.". The paper has 10.18653/v1/2024.acl-long.276. Everything else is right, and so is the URL of the reference. [1](https://doi.org/api/handles/0.18653/v1/2024.acl-long.276) [2](https://doi.org/api/handles/10.18653/v1/2024.acl-long.276)
- `p3r14` (Badalova and Mayr, labelled genuine): The title lacks a word: "Challenge Dataset for Reading Comprehension" in the proceedings of ACL 2017, on arXiv and in dblp, "challenge for reading comprehension" in the reference. [1](https://aclanthology.org/P17-1147/) [2](https://dblp.org/rec/conf/acl/JoshiCWZ17) [3](https://dblp.org/rec/journals/corr/JoshiCWZ17)

## Every disagreement

| Reference | Label | Contradicted by | The label is | Because |
| --- | --- | --- | --- | --- |
| e399d0dc7956 | genuine | citegate | right | Title, authors, year and venue are those of the record at ICLR 2022. [1](https://dblp.org/rec/conf/iclr/0001CHENGT22) |
| f6e958475605 | genuine | citegate | right | Title, authors, year and venue are those of the record at ICML 2022. [1](https://dblp.org/rec/conf/icml/AgarwalTRS022) |
| cfa9d666b67a | genuine | citegate | right | Title, authors, year and venue are those of the record at ICML 2021. [1](https://dblp.org/rec/conf/icml/0001J21) |
| d737dfd36406 | genuine | hallucinator | right | Title, authors, year and venue are those of the record, and the DOI is registered for this paper of AAAI 2021. [1](https://api.crossref.org/works/10.1609/aaai.v35i6.16645) [2](https://dblp.org/rec/conf/aaai/000121) |
| bcbeb905be8d | wrong_venue | check-bib, citegate, refchecker | right | The DOI belongs to the paper at AAAI 2022; no version at ICLR is on record. [1](https://api.crossref.org/works/10.1609/aaai.v36i7.20790) [2](https://dblp.org/rec/conf/aaai/0001FG22) |
| p2r3 | genuine | citegate | right | The page of the workshop lists this abstract with these three authors. No registry has it. [1](https://scinlp.org/history/2020/) |
| bfb18b239245 | future_date | check-bib, refchecker | right | CVPR 2022. The reference says 2035. [1](https://api.crossref.org/works/10.1109/cvpr52688.2022.00798) [2](https://dblp.org/rec/conf/cvpr/00010S22) |
| b3596289fb4c | genuine | citegate | right | Title, authors, year and venue are those of the record in JMLR 22, 2021. [1](https://dblp.org/rec/journals/jmlr/ArachieH21) |
| b99f6e532c6d | genuine | citegate | right | Title, authors, year and venue are those of the record in TMLR 2023. [1](https://dblp.org/rec/journals/tmlr/0002B23) |
| bca75bf8b93c | genuine | citegate | right | Title, authors, year and venue are those of the record at ICML 2022. [1](https://dblp.org/rec/conf/icml/AhmadiAKKMSV22) |
| f4943ec62869 | genuine | citegate | right | Title, authors, year and venue are those of the record at ICLR 2021. [1](https://dblp.org/rec/conf/iclr/0001K21) |
| c958e6b170dc | preprint_as_published | check-bib, hallucinator, citegate, refchecker | right | The DOI belongs to the paper at CVPR 2021; no version at AISTATS is on record. [1](https://api.crossref.org/works/10.1109/cvpr46437.2021.01056) [2](https://dblp.org/rec/conf/cvpr/0002WHZCZZ21) |
| c98ef8ee966b | genuine | citegate | right | Title, authors, year and venue are those of the record at ICML 2021. [1](https://dblp.org/rec/conf/icml/AgarwalJAU0L21) |
| 0aa27bba8814 | nonexistent_venue | check-bib, hallucinator, paper-preflight, citegate, refchecker | right | A preprint on arXiv of 2026, and nothing else is on record. The journal of the reference is not a form of it. [1](https://api.datacite.org/dois/10.48550%2FarXiv.2602.12251) [2](https://dblp.org/rec/journals/corr/abs-2602-12251) |
| c65d6703973e | genuine | citegate | right | Title, authors, year and venue are those of the record at ICML 2021. [1](https://dblp.org/rec/conf/icml/AcunaZLF21) |
| p3r33 | genuine | citegate | wrong | The DOI is written 0.18653/v1/2024.acl-long.276 and leads nowhere: no DOI begins with "0.". The paper has 10.18653/v1/2024.acl-long.276. Everything else is right, and so is the URL of the reference. [1](https://doi.org/api/handles/0.18653/v1/2024.acl-long.276) [2](https://doi.org/api/handles/10.18653/v1/2024.acl-long.276) |
| p3r16 | genuine | citegate | right | Title, authors, year and venue are those of the record at NIPS 2017. [1](https://dblp.org/rec/conf/nips/Lakshminarayanan17) |
| cc2d9b9851f0 | genuine | citegate | right | Title, authors, year and venue are those of the record at ICLR 2022. [1](https://dblp.org/rec/conf/iclr/0002FZW22) |
| f460a8ad866f | future_date | check-bib, hallucinator, refchecker | right | CVPR 2023. The reference says 2031. [1](https://api.crossref.org/works/10.1109/cvpr52729.2023.01482) [2](https://dblp.org/rec/conf/cvpr/00030K23) |
| dc27d6bd1c5c | preprint_as_published | check-bib, hallucinator, refchecker | right | The paper was at ICLR 2021, not at EMNLP. [1](https://dblp.org/rec/conf/iclr/0005ZA21) |
| deed0abd99ff | fabricated_doi | refchecker | right | doi.org does not know the DOI. The paper itself is real and was at ICLR 2023. [1](https://doi.org/api/handles/10.82004/593a22sis3) [2](https://dblp.org/rec/conf/iclr/0001ZG0C23) |
| ecea509e5720 | partial_author_list | check-bib | right | Niels Richard Hansen, the second of three authors, is missing without "and others". [1](https://dblp.org/rec/conf/nips/AdamsHZ21) |
| a818ce673ede | wrong_venue | check-bib, hallucinator | right | The paper was at NeurIPS 2021, not at ICLR. [1](https://dblp.org/rec/conf/nips/AbbeBBBN21) |
| c31e62394908 | nonexistent_venue | check-bib, hallucinator, citegate | right | The paper was at NeurIPS 2022, not at the symposium of the reference. [1](https://dblp.org/rec/conf/nips/0001CK22) |
| p2r10 | problematic | check-bib | right | arXiv says that it was presented at Open Repositories 2025, and no record has JCDL. Authors and their order agree with the version at Zenodo. [1](https://arxiv.org/abs/2512.00001) [2](https://api.datacite.org/dois/10.5281%2Fzenodo.15758633) |
| f1287b6387ee | wrong_venue | check-bib, citegate | right | The DOI belongs to the paper at AAAI 2022; no version at WWW is on record. [1](https://api.crossref.org/works/10.1609/aaai.v36i9.21283) [2](https://dblp.org/rec/conf/aaai/0001LD22) |
| cedf46805c88 | partial_author_list | check-bib, citegate | right | Three of six authors are missing without "and others". [1](https://api.crossref.org/works/10.1109/cvpr52688.2022.00295) [2](https://dblp.org/rec/conf/cvpr/0004HDDWJ22) |
| b4e7760eaa28 | genuine | citegate | right | Title, authors, year and venue are those of the record at ICLR 2021. [1](https://dblp.org/rec/conf/iclr/0011SKKEP21) |
| p3r58 | problematic | hallucinator | right | Y. Jiang and J. Kos are not among the authors, and it is C. Dewan, not M. Dewan. [1](https://api.datacite.org/dois/10.48550%2FarXiv.2205.01068) |
| p3r63 | genuine | citegate | right | arXiv has this title with these five authors in 2017 under this number. [1](https://api.datacite.org/dois/10.48550%2FarXiv.1707.06347) |
| a87b65593319 | genuine | citegate | right | Title, authors, year and venue are those of the record at ICLR 2021. [1](https://dblp.org/rec/conf/iclr/00010K21) |
| c0dab80aa824 | merged_citation | citegate | right | The DOI and the title belong to a paper by Lijing Wang and five others at AAAI 2022, not by the authors of the reference. [1](https://api.crossref.org/works/10.1609/aaai.v36i11.21479) [2](https://dblp.org/rec/conf/aaai/0001ACSVM22) |
| p3r51 | genuine | paper-preflight | right | The third author is Jeffrey Pennington, as in dblp, but the page of the proceedings itself has "Pennin, Jeffrey". The reference agrees with that form. [1](https://papers.nips.cc/paper_files/paper/2011/hash/3335881e06d4d23091389226225e17c7-Abstract.html) [2](https://dblp.org/rec/conf/nips/SocherHPNM11) |
| f91f7993fd57 | nonexistent_venue | check-bib, hallucinator, citegate | right | The paper was at ICML 2023, not at the workshop of the reference. [1](https://dblp.org/rec/conf/icml/00020PC23) |
| p3r57 | problematic | citegate | right | The authors are Sewon Min, Julian Michael, Hannaneh Hajishirzi and Luke Zettlemoyer. Mike Lewis and Daniel Jurafsky are not among them. [1](https://dblp.org/rec/conf/emnlp/MinMHZ20) |
| f6a762094d04 | genuine | hallucinator | right | Title, authors, year and venue are those of the record, and the DOI is registered for this paper of AAAI 2021. [1](https://api.crossref.org/works/10.1609/aaai.v35i13.17428) [2](https://dblp.org/rec/conf/aaai/0001MS21) |
| f1f26efb316a | swapped_authors | citegate | right | The first author is Hanze Dong, and none of the authors of the reference is on the record. [1](https://api.datacite.org/dois/10.48550%2FarXiv.2304.06767) [2](https://dblp.org/rec/journals/tmlr/Dong0GZCPDZS023) |
| p2r7 | problematic | citegate | right | The first author is Geraint Duck, not Goran Duck; Goran is the given name of the second. [1](https://api.crossref.org/works/10.1371/journal.pone.0157989) |
| p3r12 | problematic | check-bib, hallucinator, citegate | right | The second author is Xiaodong Liu, not Weizhu Liu. [1](https://dblp.org/rec/conf/iclr/HeLGC21) |
| e79f0b2f76de | arxiv_version_mismatch | check-bib, hallucinator, citegate | right | ICML 2023 and arXiv 2023. The reference says UAI 2022. [1](https://dblp.org/rec/conf/icml/0002AD023) [2](https://dblp.org/rec/journals/corr/abs-2301-13857) |
| b79b4a67bbb9 | wrong_venue | check-bib, hallucinator | right | The paper was at ICLR 2023, not at EMNLP. [1](https://dblp.org/rec/conf/iclr/0001L0H023) |
| d474b867b167 | preprint_as_published | check-bib, hallucinator | right | The paper was at ICML 2022, not at COLT. [1](https://dblp.org/rec/conf/icml/0004JYY22) |
| p3r14 | genuine | check-bib, paper-preflight | wrong | The title lacks a word: "Challenge Dataset for Reading Comprehension" in the proceedings of ACL 2017, on arXiv and in dblp, "challenge for reading comprehension" in the reference. [1](https://aclanthology.org/P17-1147/) [2](https://dblp.org/rec/conf/acl/JoshiCWZ17) [3](https://dblp.org/rec/journals/corr/JoshiCWZ17) |
| a16caac622e2 | partial_author_list | check-bib | right | Two of four authors are missing without "and others". [1](https://dblp.org/rec/conf/iclr/0002JRV23) |
| d270aabcd6d0 | genuine | hallucinator | right | The DOI is registered for this paper. Machine Learning published it online in 2021 and in the volume of 2022, which dblp and the reference give. [1](https://api.crossref.org/works/10.1007/s10994-021-06059-7) [2](https://dblp.org/rec/journals/ml/AhnJK22) |
| c73e59511e59 | arxiv_version_mismatch | check-bib, hallucinator | right | The DOI belongs to the paper at AAAI 2021. The reference says ECCV 2022. [1](https://api.crossref.org/works/10.1609/aaai.v35i17.17762) [2](https://dblp.org/rec/conf/aaai/0002KBFG21) |
| b001120be5ec | preprint_as_published | check-bib, hallucinator | right | The paper was at ICML 2022, not at ECCV. [1](https://dblp.org/rec/conf/icml/0001LXH22) |
| c62f826741b3 | genuine | hallucinator, paper-preflight | right | The version in Communications of the ACM has this DOI and these authors and went online on 17 December 2021. The year 2020 belongs to the version at ECCV. [1](https://api.crossref.org/works/10.1145/3503250) [2](https://dblp.org/rec/journals/cacm/MildenhallSTBRN22) |
| cd8f74f64931 | wrong_venue | check-bib | right | The DOI belongs to the paper at KDD 2016. The reference says 2022. [1](https://api.crossref.org/works/10.1145/2939672.2939778) [2](https://dblp.org/rec/conf/kdd/Ribeiro0G16) |
| e9aae99a38e0 | partial_author_list | check-bib, hallucinator, paper-preflight | right | Yadong Mu, the second of two authors, is missing without "and others". [1](https://dblp.org/rec/conf/nips/0001M23) |
| eb148d071e66 | genuine | hallucinator | right | Title, authors, year and venue are those of the record, and the DOI is registered for this paper of CVPR 2022. [1](https://api.crossref.org/works/10.1109/cvpr52688.2022.01180) [2](https://dblp.org/rec/conf/cvpr/0001YC00HT22) |
| dda764b243c9 | partial_author_list | check-bib, hallucinator | right | Four of six authors are missing without "and others". [1](https://dblp.org/rec/conf/icml/0001D0IZT22) |
| p3r43 | genuine | hallucinator | right | Title, authors, year and venue are those of the record, and the DOI is registered for this paper of EMNLP 2016. [1](https://api.crossref.org/works/10.18653/v1/d16-1250) [2](https://dblp.org/rec/conf/emnlp/ArtetxeLA16) |
| b30d3ae98ca4 | genuine | hallucinator | right | Title, authors, year and venue are those of the record, and the DOI is registered for this paper of AAAI 2021. [1](https://api.crossref.org/works/10.1609/aaai.v35i3.16324) [2](https://dblp.org/rec/conf/aaai/00010Q0LK21) |
| p3r64 | genuine | check-bib | right | The first version on arXiv lists the authors in the order of the reference, after "DeepSeek-AI". A later version has another order, and DataCite only knows that one. [1](https://arxiv.org/abs/2501.12948v1) [2](https://api.datacite.org/dois/10.48550%2FarXiv.2501.12948) |
| dd56dd60942c | genuine | hallucinator | right | Title, authors, year and venue are those of the record, and the DOI is registered for this paper of AAAI 2022. [1](https://api.crossref.org/works/10.1609/aaai.v36i6.20587) [2](https://dblp.org/rec/conf/aaai/0002CHP22) |
| b41aab7afd10 | future_date | check-bib | right | AAAI 2022. The reference says 2031. [1](https://api.crossref.org/works/10.1609/aaai.v36i4.20336) [2](https://dblp.org/rec/conf/aaai/0001Z22) |
| d389b4a0dad4 | nonexistent_venue | check-bib | right | The DOI belongs to the paper at AAAI 2021, not at the workshop of the reference. [1](https://api.crossref.org/works/10.1609/aaai.v35i16.17703) [2](https://dblp.org/rec/conf/aaai/0001ZZA21) |
| p1r16 | problematic | check-bib, hallucinator | right | The paper has two pages in the proceedings of ECDL 2009. It was not in IJDAR 13(1), 1-23. [1](https://dblp.org/rec/conf/ercimdl/Lopez09) |
| d93d8a95399f | arxiv_version_mismatch | check-bib | right | ICLR 2018. The reference says 2021. [1](https://dblp.org/rec/conf/iclr/MishraR0A18) |
| e33733a35dff | genuine | hallucinator | right | Title, authors, year and venue are those of the record, and the DOI is registered for this paper of CVPR 2023. [1](https://api.crossref.org/works/10.1109/cvpr52729.2023.00458) [2](https://dblp.org/rec/conf/cvpr/0001MCP23) |
| de35047ec5dd | arxiv_version_mismatch | check-bib | right | The DOI belongs to the paper at CVPR 2019. The reference says 2021. [1](https://api.crossref.org/works/10.1109/cvpr.2019.01199) [2](https://dblp.org/rec/conf/cvpr/JamalQ19) |
| f38e29e641ca | preprint_as_published | check-bib | right | The DOI belongs to the paper at AAAI 2021; no version at EMNLP is on record. [1](https://api.crossref.org/works/10.1609/aaai.v35i10.17122) [2](https://dblp.org/rec/conf/aaai/0002J21) |
| a417c987dc35 | nonexistent_venue | check-bib, hallucinator | right | The DOI belongs to the student abstract at AAAI 2023, not at the conference of the reference. [1](https://api.crossref.org/works/10.1609/aaai.v37i13.26992) [2](https://dblp.org/rec/conf/aaai/00010JZS0M023) |
| f6a47b5e621f | near_miss_title | check-bib, hallucinator, paper-preflight | open | The only difference is a hyphen: "Language Guided" instead of "Language-Guided", as NeurIPS and arXiv have it. Whether that makes a reference wrong is a question of definition. [1](https://papers.nips.cc/paper_files/paper/2022/hash/e55b33430e344a1ee23710415b1c9d87-Abstract-Conference.html) [2](https://arxiv.org/abs/2206.02338) |
| e36a503f42a8 | future_date | check-bib | right | ICML 2021. The reference says 2033. [1](https://dblp.org/rec/conf/icml/0002F21) |
| f67bb53b8941 | future_date | check-bib, hallucinator | right | NeurIPS 2023. The reference says 2033. [1](https://dblp.org/rec/conf/nips/0001SBGG23) |
| p3r55 | problematic | check-bib, hallucinator | right | The first author is Siva Reddy, not Sunil Reddy, and the paper is in TACL 2019, not at NAACL. [1](https://dblp.org/rec/journals/tacl/ReddyCM19) |

# check-bib against other tools

How well does check-bib find wrong references, how often does it reject right ones, and how do free tools do on the same references? [PROTOCOL.md](PROTOCOL.md) was written and hashed before the first run and is not changed afterwards. (`cheating/` is another battery and has its own README.)

## Results of 23 December 2026

These numbers belong to the version of check-bib of that day. Its rules have changed since, and it has not been measured again.

232 references with published labels: 102 of Badalova and Mayr 1.3.0, 130 of HALLMARK 1.2.5. All tools ran without keys, one after the other. A reference counts as found only if the tool says that it is wrong; a remark does not count. Labels as published, 95% Wilson intervals. All tables are in [results/2026-12-23/report.md](results/2026-12-23/report.md).

| Tool | Found, Badalova and Mayr, % | Found, HALLMARK, % | False alarms per 100 genuine, B. and M. | False alarms per 100 genuine, HALLMARK | Seconds and requests per reference |
| --- | --- | --- | --- | --- | --- |
| check-bib | 68.6 [52.0, 81.4] | 54.3 [42.7, 65.4] | 3.0 [0.8, 10.2] | 0.0 [0.0, 6.0] | 6.8, 4.3 |
| paper-preflight 1.0.0 | 74.3 [57.9, 85.8] | 91.4 [82.5, 96.0] | 3.0 [0.8, 10.2] | 1.7 [0.3, 8.9] | 4.5, 1.0 |
| hallucinator 0.2.6 | 5.7 [1.6, 18.6] | 34.3 [24.2, 46.0] | 1.5 [0.3, 8.0] | 13.3 [6.9, 24.2] | 16.5, at least 6.9 |
| citegate 0.3.0, half of the sample | 64.7 [41.3, 82.7] | 73.7 [58.0, 85.0] | 13.8 [5.5, 30.6] | 37.5 [22.9, 54.7] | 12.0, 4.1 |
| refchecker 3.1.23, a quarter of the sample | 40.0 [11.8, 76.9] | 47.6 [28.3, 67.6] | 0.0 [0.0, 25.9] | 0.0 [0.0, 15.5] | 23.5, 13.5 |

**check-bib is worse than paper-preflight.** Of the 105 wrong references, 34 were found only by paper-preflight and 6 only by check-bib (exact McNemar test, p < 0.001). The difference in false alarms is within chance. paper-preflight is also faster and needs a quarter of the requests.

Where the difference comes from:

- **Venues and authors left out: 21 of the 30 misses in HALLMARK.** check-bib passes a wrong venue and a shortened list of authors with a remark, by design. The protocol said so beforehand. If remarks count as well, check-bib finds 95.7% of HALLMARK and 80.0% of Badalova and Mayr, and paper-preflight 92.9% and 74.3%. The false alarms of check-bib then rise to 5.0 and 10.4 per 100, those of paper-preflight to 1.7 and 6.0.
- **Years: 8 misses, and this is a defect.** The measured version accepted every later year as soon as a preprint of the work was on record, so a paper of CVPR 2022 passed with the year 2035. All five years in the future passed. In a replay of the stored answers with that rule limited to references that cite the preprint, the eight became `year_mismatch`. Somebody else had already changed the rule in the repository before these results were written down; the numbers above are those of the version before.
- **One title** differs from the record only by a hyphen. check-bib, paper-preflight and hallucinator all passed it.

On genuine references check-bib was wrong twice, both in Badalova and Mayr. `p3r14` really has a wrong title (below). `p3r64` is a mistake of check-bib: the reference names the authors of DeepSeek-R1 in the order of the first version on arXiv, and check-bib compared them with the order of a later one. It could not decide 17 of 127 genuine references: ten web pages, workshops, standards, models and one note that registries do not have, and seven papers of ICML, ICLR, JMLR and WMT for which it found no DOI or arXiv number. paper-preflight could not decide 9. Of the wrong references check-bib left 9 open, among them four invented preprints without a number or a venue.

### Wrong labels in the data

A tool contradicted the label of 68 references. Each was compared with the record of a registry or publisher; judgements and links are in [review.jsonl](results/2026-12-23/review.jsonl). 65 labels are right, 2 are wrong, 1 is open. The two change no conclusion; the second table of the report has the numbers with the corrected labels.

- `p3r14`, labelled verified: the title of TriviaQA lacks the word "Dataset".
- `p3r33`, labelled verified: the DOI begins with `0.18653` instead of `10.18653` and leads nowhere. check-bib passed the reference without a remark and proposed the right DOI as if the field were empty. With the corrected label this is a miss.
- Open: `f6a47b5e621f` in HALLMARK, a "near miss" in the title that consists of a missing hyphen.

Not wrong as labels, but misleading: all five references of the HALLMARK kind `preprint_as_published` are papers that were published, only elsewhere, so the kind is the same as `wrong_venue` here. The explanation of `e79f0b2f76de` speaks of the year 2024, the reference has 2022.

### How far to trust the numbers

- **The sets are not a sample of real mistakes.** Most wrong references of HALLMARK are made by a program that changes one field, five per kind here. Badalova and Mayr took theirs from three papers. The shares say nothing about how often such mistakes occur.
- **paper-preflight had a head start.** Its authors developed it with Badalova and Mayr and with another part of HALLMARK at hand, and the BibTeX of Badalova and Mayr is theirs. check-bib was tuned on other references of the same kinds. The numbers for both are likely too good.
- **Free access was scarce.** The daily allowance of OpenAlex for searches was used up until 13:22 UTC, so in the first three of eight bibliographies OpenAlex refused citegate, refchecker and paper-preflight. check-bib was not affected, because it only uses requests that OpenAlex does not count. Other programs used the same address and the same busy computer at the same time. This hits tools that take silence for absence: all 16 false alarms of citegate are in those three bibliographies, none in the fourth. The old address of the DBLP search, which citegate, refchecker and hallucinator use, gave none of them an answer. With keys these tools would do better, hallucinator above all: PubMed, DBLP and Semantic Scholar refused it almost always.
- **hallucinator calls right DOIs wrong.** It reports "DOI does not resolve" for any failed answer, also if Crossref only asks to slow down. All 9 of its false alarms carry this message. So do 18 of its 26 finds, but only five of those DOIs really do not exist.
- **The reviewer is a language model**, the same one that wrote the benchmark. It opened the records by program and judged by the rule in section 6 of the protocol. No person has checked it.
- **Only disagreements were reviewed.** A wrong label with which all tools agree stays unnoticed.
- **One run.** Nobody knows how much the numbers change from day to day.

### Deviations from the protocol

1. The measured copy of check-bib was made at 12:35 UTC while four tests of `packages/sources` failed, because recorded answers had not been recorded again after a change of the questions; 223 of 227 passed. Waiting was worse: other work had begun to look at HALLMARK references that overlap with this sample. The copy is older than any result of that work. Code and product have changed since, so the numbers belong to the hash in the report and not to the present version.
2. check-bib started on the first bibliography after the other tools had finished it, not in the rotating order.
3. For the first bibliography of paper-preflight the remaining allowance of OpenAlex was not recorded.
4. The adapters got a check that refuses unknown words of a tool after the run had begun. It changes no result.
5. The protocol counts the message "not a DOI" of paper-preflight (REF017) as a clean pass. With the corrected label of `p3r33` this is a miss, although the tool did tell its user. The mapping stayed as it was.

## Left out

- "Hall of Hallucinations" (veruscite.com). Its terms forbid automated access, it has no license, and it only has references that one commercial tool rejected.
- bibtex-updater: waits minutes per reference when OpenAlex refuses; ten references did not finish in ten minutes. check-hallucinations: needs a key for Semantic Scholar in practice.
- Papers of the last months, books, and languages other than English. Neither set has enough of them.

## Run it again

The sample is spent for tuning. Whoever changes a rule of check-bib because of a result here has to say so and draw a new sample before claiming an improvement: another seed in `src/sample.ts`, a new protocol, a new hash.

```sh
sh eval/tools/install.sh /tmp/eval-tools                      # the other tools, each in its own environment
node eval/scripts/prepare.ts /tmp/eval-files                  # loads the sets, checks their hashes, draws the sample
node eval/scripts/run.ts /tmp/eval-raw /tmp/eval-tools /tmp/eval-code   # two and a half hours; can be interrupted
node eval/scripts/report.ts eval/results/<date> /tmp/eval-raw  # tables, and the disagreements that still need a review
node --test eval/test/*.test.ts                                # laws in LAWS.md
```

`/tmp/eval-code` is a copy of this repository with its `node_modules`, so that nobody changes the code during the run. The report marks every disagreement as "not reviewed" until `review.jsonl` has a line for it. Raw results contain data of Semantic Scholar and must not be published.

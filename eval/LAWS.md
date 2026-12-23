# Laws of the benchmark

What a reader may rely on when reading the numbers. `test/laws.test.ts` checks that every named test exists.

## The references

| Law | Proof |
|---|---|
| E1. Only the published files are used. A file with another hash is refused. | `test/sample.test.ts`: "a file with another hash is refused" |
| E2. The sample is the one that the protocol names, and hashes chose it. | `test/sample.test.ts`: "is the one that the protocol names" |
| E3. The order of the files does not change the choice. | `test/sample.test.ts`: "depends on the hashes alone, not on the order of the files" |
| E4. No reference was used to develop check-bib: none is in its development set. | `test/sample.test.ts`: "has no work of the development set of check-bib" |
| E5. None is in its code or in its other tests. This fails as soon as somebody develops against the sample. | `test/sample.test.ts`: "occurs in no other test and no code of check-bib" |
| E6. A tool sees nothing that gives a label away. | `test/sample.test.ts`: "tells a tool nothing about the labels" |

## What the tools say

| Law | Proof |
|---|---|
| E7. The words of a tool become outcomes as the protocol has it. | `test/adapters.test.ts`: "what the tools say is read as the protocol has it" |
| E8. A word that the protocol does not name stops the reading. | `test/adapters.test.ts`: "a word that the protocol does not know stops the reading" |
| E9. News about a real work, such as a retraction, counts neither for nor against anybody. | `test/adapters.test.ts`: "a retracted work is news, and no tool gets credit or blame for it" |
| E10. What a tool does not mention is not a pass. | `test/score.test.ts`: "a tool that says nothing of a reference has not passed it" |
| E11. Results that are counted by number are never given to a neighbour. | `test/adapters.test.ts`: "results that are counted by number cannot slip to the neighbour" |

## Manners

| Law | Proof |
|---|---|
| E12. Every attempt counts as a request, also redirects, refusals and failures. | `test/shim.test.ts`: "every attempt is counted, with redirects, refusals and failures" |
| E13. No service is asked faster than it allows anonymous users. | `test/shim.test.ts`: "two requests to one service keep its distance" |
| E14. The same holds for a program whose requests cannot be seen. | `test/shim.test.ts`: "what goes through the tunnel to a slow registry keeps the distance, and arrives whole" |
| E15. A request with an email address is not sent. | `test/shim.test.ts`: "a request with an email address is not sent" |

## The numbers

| Law | Proof |
|---|---|
| E16. Every reference is counted once, and what stayed open is shown. | `test/score.test.ts`: "every reference is counted once, in every reading" |
| E17. Shares come with Wilson intervals. | `test/score.test.ts`: "intervals are Wilson's, also at the ends" |
| E18. Two tools are compared only on what both got. | `test/score.test.ts`: "the comparison of two tools uses only what both were asked, and the exact test" |
| E19. A tool answers for all that it got, and for nothing else. | `test/report.test.ts`: "counts a tool only on what it was asked, and everything that it was asked" |
| E20. The first table has the published labels. Only a label that the review calls wrong changes sides, and only in the second table. | `test/report.test.ts`: "keeps the published labels in the first table and changes sides only for labels that the review calls wrong" |
| E21. The tables follow from the stored outcomes. | `test/report.test.ts`: "the tables follow from what is stored, and nobody edited them" |
| E22. Every disagreement between a tool and a label was looked at, and a label is called wrong only with evidence. | `test/report.test.ts`: "every disagreement was reviewed, with evidence for each label that is called wrong" |
| E23. All tools ran under one protocol, on one sample, and check-bib in one version. | `test/report.test.ts`: "every tool got what the protocol gives it, under the protocol and the sample of this folder" |
| E24. The time and the requests of a call are its own: what a tool has started ends with it, at the limit at the latest. | `test/call.test.ts`: "ends at its limit with everything that the tool has started, and what was written is kept" |

## What these laws do not cover

- **The registries.** They change, and they refuse anonymous users at times that nobody controls. Another day gives other numbers.
- **The review.** A language model wrote it. Its evidence is there to be checked; that it judged rightly is not proved.
- **hallucinator's requests.** It cannot be made to count them, so they are counted from its log and are a lower bound.
- **Pace of check-bib.** It keeps its own pace, which is a law of `packages/sources` (Q2).

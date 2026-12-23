# Laws of the audit bundle

The export of a bundle, its report and the offline verification. Nothing here gives a label or lets a document be released: that is decided in `packages/kernel` (its LAWS.md), and the second verifier in `py/verify` computes the same from the format alone.

## The report of a bundle

`report.html` is a function of the head, the chain and the texts that the bundle has. The verifier renders it again and compares the bytes.

| Law | Test |
|---|---|
| RP1. Every sentence and title of the document is in the report once, also the ones that were rejected, taken out or replaced, with its label in words. | `test/report/report.test.ts`: "is there once for every sentence and title of the document, with its label in words" |
| RP2. Next to the label stands why the sentence has it. | `test/report/report.test.ts`: "says why it has its label" |
| RP3. Where a person set the result of a check aside, the report never says that every check passed. | `test/report/report.test.ts`: "never says that all is well if a person set a result aside" |
| RP4. The exact words are marked where they stand in their passage. If the passage may not be passed on, the report says so and names its place in the source. | `test/report/report.test.ts`: "shows the exact quotation where it stands in its passage" |
| RP5. A long passage is cut around the words in question, and the report counts what it leaves out. | `test/report/report.test.ts`: "is cut if it is longer than any reader needs, says by how much, and keeps the words in question" |
| RP6. Every version, verdict and decision about a sentence stands with it, in the order of the ledger. | `test/report/report.test.ts`: "has the whole record: versions, verdicts and decisions in the order of the ledger" |
| RP7. Whatever a model, a source, a registry or a person wrote is text and nothing else, wherever the ledger has it, and stands in an element that shows whose words it is. | `test/report/report.test.ts`: "stands only where a reader sees that it is not from the kernel" |
| RP8. A label has no word from outside in it. | `test/report/report.test.ts`: "cannot stand in the place of a label" |
| RP9. Characters that nobody sees or that turn a line around are shown as their codes, and so are marks piled on one letter. | `test/report/report.test.ts`: "shows what a reader would not see, and does not turn or cover the lines around it" |
| RP10. An address from outside is a link only if it is plain ASCII, `http` or `https`, and has no name before the host. | `test/report/report.test.ts`: "becomes a link only if it is a plain address of the web" |
| RP11. The page has no script, form, frame, image or address that a browser loads by itself. | `test/report/report.test.ts`: "has nothing that runs, sends, embeds or loads" |
| RP12. A policy at its beginning forbids all of that and admits one style sheet, by its hash. | `test/report/report.test.ts`: "forbids it, too, before anything else is read" |
| RP13. What the bundle does not prove comes first, before any label. | `test/report/report.test.ts`: "says what the bundle does not prove before anything else, and no less loudly than what it promises" |
| RP14. Files and events that the bundle lacks are listed with the reason, and so is every loss that a person accepted. | `test/report/report.test.ts`: "is listed with the reason: every file, every hidden event by type and document, every loss" |
| RP15. A text that the bundle leaves out is not in the report either, although the exporter could read it. | `test/report/report.test.ts`: "is not in the report either, although the exporter could read it" |
| RP16. The renderer never asks for a private file. | `test/report/report.test.ts`: "is not even asked for if it is private, whatever a ledger says that it is" |
| RP17. The same head, chain and texts give the same bytes, on Node and on Bun. A changed byte fails the test until somebody decides about the version of the report. | `test/report/report.test.ts`: "gives these bytes, on every machine and in every runtime" |
| RP18. The time zone of a computer changes nothing. | `test/report/report.test.ts`: "has the same bytes in every time zone, and in one run of the program and the next" |
| RP19. A chain that lacks what its head names gives an error and no report. | `test/report/report.test.ts`: "gives no report instead of another one" |
| RP20. Headings leave out no level. | `test/report/report.test.ts`: "gives the headings in their order, so that nobody who hears it gets lost" |
| RP21. Every link inside the page leads to one place that exists. | `test/report/report.test.ts`: "leads only to places that it has, each of them once" |
| RP22. Text has a contrast of at least 4.5 to 1, in light and in dark. | `test/report/report.test.ts`: "can be read in light and in dark" |
| RP23. What the auditor caught comes with its interval, its family next to that of the author, and what the first check had let through. | `test/report/report.test.ts`: "gives what the auditor caught, with the interval, its family, the gap and the sandbox" |
| RP24. What nobody measured is called unknown: the catch rate of an auditor, its family, an audit that never ended. | `test/report/report.test.ts`: "does not hide what nobody knows" |
| RP25. Intervals are those of Clopper and Pearson and never narrower. | `test/report/statistics.test.ts`: "are those of the published vectors" |
| RP26. Only completed audits by the auditor in office count for its catch rate. | `test/report/statistics.test.ts`: "adds up the probes of every completed audit by the auditor in office, and of no other" |

## The format of an audit bundle

`docs/bundle-format.md` is the contract with verifiers that others write. What a program can check of it, it checks.

| Law | Test |
|---|---|
| F1. The published tables and test vectors are what the kernel computes. A changed result shows as a changed file and cannot slip through. | `test/conformance/conformance.test.ts`: "are byte for byte what the kernel computes today" |
| F2. `conformance/` has no file that nobody maintains, and its guide explains every one. | `test/conformance/conformance.test.ts`: "have nothing that no program and no person maintains" |
| F3. Every finding of a verifier is defined in the document, and so are its steps, the format versions and the derived files. | `test/conformance/conformance.test.ts`: "names every step, finding, version and derived file that the schemas have" |
| F4. The documents name only constants that the kernel has: whoever renames one learns that a contract uses it. | `test/conformance/conformance.test.ts`: "refers only to constants that the table has" |
| F5. Every finding that can be made offline has a forgery in the corpus of damage that has to lead to it. | `test/conformance/conformance.test.ts`: "has a case for every finding of a verifier that works offline and without options" |
| F6. The corpus says of every forgery that passes who notices it. | `test/conformance/conformance.test.ts`: "expects only findings that exist, and says what a success means" |
| F7. The bundle that was written anew from beginning to end is in the corpus, and passes. | `test/conformance/conformance.test.ts`: "contains the bundle that was written anew from beginning to end, and that passes" |
| F8. Intervals and bounds are the last step that their definition allows. | `test/conformance/conformance.test.ts`: "are the last step that the definition allows" |
| F9. Every reason, flag, label and finding in the documents is a word of the schemas. | `test/conformance/conformance.test.ts`: "uses no code that no schema has" |

## Writing a bundle

`planBundle` says everything that will be in the bundle, `writeBundle` writes it to a new file, and `publishBundle` gives that file its name after somebody has verified it.

| Law | Test |
|---|---|
| B1. Equal projects up to the same event and equal choices give the same bytes, on any day, in any time zone, and while the ledger grows. | `test/bundle/plan.test.ts`: "is the same for the same project, on any day, in any time zone, and while the ledger grows" |
| B2. Size, digest, hidden events and missing files are known before a byte is written, and they are exact. | `test/bundle/plan.test.ts`: "tells the exact size and the digest of the archive before a byte of it is written" |
| B3. A person sees first what will be hidden and what will be missing, and why. | `test/bundle/plan.test.ts`: "shows what will be hidden and what will be missing, and why" |
| B4. Nothing of another document gets out: no word, no name, no file and no hash of one. | `test/bundle/plan.test.ts`: "gives nothing of another document away: not a word, not a name, not a file, not a hash of one" |
| B5. What another document found out about a source of this one is in the bundle. | `test/bundle/plan.test.ts`: "shows a retraction that another document found" |
| B6. Conversations and work files are in a bundle only if somebody asked for them. | `test/bundle/plan.test.ts`: "has a private text only if it was asked for, and says so in the head" |
| B7. An unsigned release, a document without a build and a build that is out of date are refused, each with its own word. | `test/bundle/plan.test.ts`: "is refused with a reason that says what to do" |
| B8. A draft never shows an old build as that of today. | `test/bundle/plan.test.ts`: "does not show an old build as the draft of today" |
| B9. A damaged ledger or a lost blob ends the export. | `test/bundle/plan.test.ts`: "is not made from a ledger or a store with damage" |
| B10. An export that was interrupted, met a full disk or was aborted leaves no file. | `test/bundle/write.test.ts`: "leaves no file behind when it is interrupted, wherever that happens" |
| B11. A blob that was changed or lost after the plan ends the export, also one that is too long to be held in memory. | `test/bundle/write.test.ts`: "ends with an error and no file when a blob was changed or lost since the plan" |
| B12. Neither writing nor naming a bundle ever replaces a file, and a link is a file as well. | `test/bundle/write.test.ts`: "never replaces another file, and says when it is the same one" |
| B13. The archive is that of the format, byte for byte. | `test/bundle/vectors.test.ts`: "the archive is that of the format, byte for byte, and its size is known before" |
| B14. Long work gives the event loop its turn. | `test/bundle/write.test.ts`: "lets others work meanwhile" |

## Verifying a bundle

`verifyBundle` believes nothing that a bundle says about itself. It repeats the work with the functions that did it and compares. The rules are those of `docs/bundle-format.md`, section 9; the laws are about what they achieve.

| Law | Test |
|---|---|
| V1. Every forgery of the corpus is done to a real bundle and leads to the exit code and the finding that the corpus names. No case is left out. | `test/verify/corpus.test.ts`: "is covered case by case, and by no case that it does not have" |
| V2. Honest bundles pass, and what a pass does not prove stands next to it, in full. | `test/verify/answer.test.ts`: "says of an honest release that it passed, and next to it what that does not prove" |
| V3. What was proven, what was only compared with other records and what nobody can prove are three things, and the answer never mixes them. | `test/verify/answer.test.ts`: "keeps apart what was proven and what was only compared with other records" |
| V4. A broken bundle is called broken, with the place, and gets no comfort from the limits. | `test/verify/answer.test.ts`: "says of a broken bundle what is broken and where, and comforts nobody with limits" |
| V5. What could not be read, or is of a later format, gets no verdict, and the answer does not sound like one. | `test/verify/answer.test.ts`: "is no verdict when there is nothing to judge, and does not sound like one" |
| V6. The chain is read as the published vectors say, line by line. | `test/verify/chain.test.ts`: "the chain of a bundle" |
| V7. No changed byte passes, wherever it is. | `test/verify/hostile.test.ts`: "no change of a single byte passes, wherever it is" |
| V8. A number in an archive is no reason to allocate memory or to spend time. | `test/verify/hostile.test.ts`: "sizes that are lies cost neither memory nor time" |
| V9. No name leads out of the archive, and no link in a folder is followed. | `test/verify/hostile.test.ts`: "a folder is never left through a link, and a pipe in it does not stop the reader" |
| V10. Texts nested without end are a finding and no crash. | `test/verify/hostile.test.ts`: "texts that are nested without end, or lines without end, are findings" |
| V11. A verifier writes nothing. | `test/verify/answer.test.ts`: "writes nothing, next to the bundle or in it" |
| V12. Nothing in a bundle steers a terminal or imitates the verdict. | `test/verify/answer.test.ts`: "steers no terminal and hides nothing, whatever a bundle has in its names and texts" |
| V13. A million findings of one kind are a hundred and a number, in the same order every time. | `test/verify/answer.test.ts`: "names at most a hundred places of one kind and counts the rest, in the same order every time" |
| V14. The registries are asked only if somebody wants that, and a new answer changes no other step. | `test/verify/more.test.ts`: "agree with a bundle that is still true, and are asked only if somebody wants that" |
| V15. What cannot have been true then is a contradiction; what time explains is none. | `test/verify/more.test.ts`: "do not turn what time explains into an accusation" |
| V16. A registry that is silent accuses nobody. | `test/verify/more.test.ts`: "that are silent accuse nobody" |
| V17. Own copies count by their hash, and their text only if the same program takes the same text out of them. | `test/verify/more.test.ts`: "give their text only if the same program takes the same text out of them" |
| V18. A bibliography check belongs to one file: another one, or other entries in it, is a contradiction. | `test/verify/more.test.ts`: "passes only with this file and these entries" |
| V19. A history that makes no sense gets a verdict like any other. A verifier that trips over a bundle would say nothing about it. | `test/verify/nonsense.test.ts`: "gets a verdict and no excuse" |
| V20. The rules of the format for which the corpus has no case are tried as well. | `test/verify/rules.test.ts`: "a verifier also notices" |
| V21. Long work gives the event loop its turn, and ends when somebody wants that. | `test/verify/answer.test.ts`: "leaves room for others while it is made" |
| V22. A file of a person that nobody could identify neither passes nor fails by the word of a registry. | `test/verify/rules.test.ts`: "has no result that a registry could give: it neither passes nor fails" |

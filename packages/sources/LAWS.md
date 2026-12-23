# Laws of the sources package

This package asks registries, reads bibliographies and fetches texts. It decides nothing about truth: the verdicts are derived in `packages/kernel/src/registry` from the responses that are recorded here. Each law names the test that proves it, and `tools/architecture.test.ts` checks that the test exists.

## Asking registries

| Law | Proof |
|---|---|
| Q1. Every request that a check depends on is a question of the kernel, asked once. | `test/client.test.ts`: "puts DOIs together, asks each question once, and every request is a question of the kernel" |
| Q2. A registry gets one request at a time, at the pace it asks for. | `test/client.test.ts`: "keeps the pace each registry asks for, one request at a time" |
| Q3. A failure is recorded as silence, and one bad identifier does not silence the others. | `test/client.test.ts`: "one bad DOI does not silence the others in its request" |
| Q4. Keys and the contact address are sent and never recorded. | `test/client.test.ts`: "keys and the contact address are sent and never recorded" |
| Q5. A check ends also when nobody answers. | `test/client.test.ts`: "settling a derivation ends when nobody answers any more" |
| Q6. Of a bibliography only identifiers, titles, surnames and names of journals leave the machine. | `test/check-bib.test.ts`: "only identifiers, titles, surnames and names of journals leave the machine" |
| Q7. A check asks OpenAlex only for what it gives away, so it needs no key and no budget. | `test/client.test.ts`: "a check asks OpenAlex only for what it gives away" |
| Q8. An error in the program ends a check. It is not taken for silence. | `test/client.test.ts`: "an error in the program ends the check instead of leaving it waiting" |
| Q9. When a registry is given up, that is on record, and the other registries are asked for what they know. | `test/client.test.ts`: "where a registry is given up, what the others know still counts" |
| Q10. A check that was called off sends nothing more. | `test/client.test.ts`: "a check that was called off sends nothing more" |

## Checking a bibliography

| Law | Proof |
|---|---|
| C1. No genuine entry of the development set, of the two samples of HALLMARK or of the sample of other sciences is called wrong. | `test/corpus.test.ts`: "no genuine entry is called wrong, and the results are as recorded" |
| C2. Whichever registry is down, no genuine entry fails, and no wrong one passes because of it. | `test/corpus.test.ts`: "whichever registry is down, no genuine entry fails, and nothing passes that did not" |
| C3. The cases are the ones that were measured. | `test/corpus.test.ts`: "every case is the one that was pinned" |
| C4. The recorded responses alone repeat every check of the report. | `test/check-bib.test.ts`: "its checks are valid records, and the stored responses alone repeat them" |
| C5. What could not be read is in the report and in the ledger. | `test/bibliography.test.ts`: "the record names what was dropped, and is valid" |
| C6. Reading a bibliography ends, whatever is in the file. | `test/bibtex.test.ts`: "hostile input ends, with errors or without" |
| C7. The time to read a file grows with its size, whatever is in it. | `test/bibtex.test.ts`: "the time to read a file grows with its size, whatever is in it" |
| C8. The same holds for LaTeX. | `test/tex.test.ts`: "hostile input ends in time that grows with its size" |
| C9. A file without a readable entry is a problem and not an empty bibliography. | `test/bibliography.test.ts`: "a file without a single readable entry is a problem, not an empty bibliography" |
| C10. Text in an encoding that nobody recognises is left out, and the reader is told. | `test/bibliography.test.ts`: "the other encodings of old files are read, or the text is left out and that is said" |
| C11. The report shows whose an identifier is if it belongs to another work. | `test/check-bib.test.ts`: "a wrong DOI: whose it is, and the right one" |
| C12. Every entry that BibTeX would print is checked, whatever its type is called and wherever it stands. | `test/bibtex.test.ts`: "whatever BibTeX prints is read, also an entry of an unknown type, in a comment or in a steering one" |
| C13. Where programs would print different things from one entry, it is read as BibTeX reads it, and the report says so. | `test/bibtex.test.ts`: "where programs read an entry differently, it is read as BibTeX does, and that is reported" |
| C14. Of a damaged entry everything is checked that BibTeX prints, and the damage is in the report. | `test/bibtex.test.ts`: "of a damaged entry everything is read that BibTeX prints" |
| C15. A printed reference has the title that its style marks, or that the punctuation of the usual styles ends for certain. Otherwise it has none. | `test/tex.test.ts`: "reads the styles that mark nothing, where their punctuation shows the end of the title" |
| C16. A journal is no author. | `test/tex.test.ts`: "a journal whose name begins with an initial is no author" |
| C17. A registry is called silent only where the result depends on it. | `test/check-bib.test.ts`: "who was silent is named only where the result depends on it" |

## Searching and reading

| Law | Proof |
|---|---|
| T1. The same answers give the same candidates in the same order. | `test/search.test.ts`: "the same answers give the same order" |
| T2. Nothing of Semantic Scholar is stored except a hash, and no check uses it. | `test/search.test.ts`: "Semantic Scholar suggests candidates and leaves only a hash" |
| T3. The published version is read before the preprint, and the record says exactly which version it was. | `test/reading.test.ts`: "then the published version, then the accepted one, then arXiv, and says exactly which it was" |
| T4. A license counts only with its version, stated by the host of the text or by two registries. | `test/reading.test.ts`: "a license counts with its version, and only if two parties state it" |
| T5. "No open copy" is said only if everybody who would know answered. | `test/reading.test.ts`: "when a registry did not answer, nobody says that there is no open copy" |
| T6. Importing a library sends nothing. What an identification would send is listed first. | `test/library.test.ts`: "before anything is sent, the person sees exactly what and where to" |
| T7. Whatever identifying a file sends was in that list. | `test/library.test.ts`: "whatever identifying a file sends was in the list before" |
| T8. A record that is not of this work gives neither a copy nor an abstract. | `test/reading.test.ts`: "a record that is not of this work gives neither a copy nor an abstract, whatever made the registry send it" |
| T9. An abstract is called the published one only if it can be no other version's. | `test/reading.test.ts`: "an abstract is called published only if it can be no other version's" |
| T10. Two works that share a title and an editor stay two. | `test/search.test.ts`: "two editorials of one editor are two works, whatever lies between them" |

## What these laws do not cover

- **The registries themselves.** The tests replay recorded answers. When a registry changes its format, its answers become silence and the results `inconclusive`; that has to be noticed from outside.
- **Zotero.** The adapter follows the source code of Zotero's local API of December 2026. It has been tested against made-up answers, not against a running Zotero.
- **How representative the numbers are.** The sets are small (126, 60 and 60 entries), and most of their entries are from computer science. A venue that does not fit, a shortened list of authors and a preprint cited under the venue of its publication are flags of a pass, not failures.

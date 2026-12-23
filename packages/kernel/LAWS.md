# Laws of the kernel

Each law holds on Bun and on Node, and names the test that proves it. A test in `tools/architecture.test.ts` checks that every test named here exists.

## Canonical JSON and hashes

| Law | Test |
|---|---|
| J1. A value has one canonical form, independent of key order, and reading it back gives the same value. | `test/core/jcs.test.ts`: "property: parse(jcs(x)) equals x, and jcs is a fixed point" |
| J2. Keys and strings are written as RFC 8785 says. | `test/core/jcs.test.ts`: "sorts keys by UTF-16 code units (RFC 8785, 3.2.3)" |
| J3. What has no exact form is refused: floats, unsafe integers, lone surrogates, `undefined`, anything but plain objects and dense arrays. | `test/core/jcs.test.ts`: "refuses everything that has no single exact form" |

## Blobs

| Law | Test |
|---|---|
| B1. The kernel computes the hash itself, and bytes that do not match it are never returned. | `test/core/blobs.test.ts`: "a damaged or missing blob is an error on read, never data" |
| B2. A blob appears whole or not at all, and is not rewritten. | `test/core/blobs.test.ts`: "leaves no temporary files behind and does not rewrite an existing blob" |
| B3. A reference to source text names its sources. | `test/core/blobs.test.ts`: "source text without a source is refused" |
| B4. The hash of a chat message, a work file or model traffic does not help to guess its content: 128 random bits are hashed with it and stored only with it. | `test/core/blobs.test.ts`: "equal messages give different hashes, and none of them is the hash of the message" |
| B5. When a hash is returned, its content, its name and every folder down from the project are on the disk, whoever has made them. | `test/core/blobs.test.ts`: "everything between the store and the blob is synced before the hash is returned, whoever made it" |
| B6. A store never makes the folder it lies in, so a project that was moved or deleted does not come back in part. | `test/core/blobs.test.ts`: "a project that was moved or deleted does not come back in part" |

## Ledger

| Law | Test |
|---|---|
| L1. Every line is the canonical form of a valid event that continues the hash chain. | `test/core/ledger.test.ts`: "each line is the JCS of an event whose hash covers everything else" |
| L2. A ledger with any changed byte does not load. | `test/core/ledger.test.ts`: "any changed byte" |
| L3. A ledger with a dropped, repeated or swapped line does not load, also when the last line is missing. | `test/core/ledger.test.ts`: "any dropped, duplicated or swapped line, the last one included" |
| L4. An event is visible only after it is synced to disk, also when a ledger is opened again after a crash. | `test/core/ledger.test.ts`: "nothing is visible before the sync returns, also when a ledger is opened again" |
| L5. An acknowledged event survives the death of the process. | `test/core/lock.test.ts`: "SIGKILL during appends: every event whose append returned is in the ledger" |
| L6. After a failed write nothing more is accepted. | `test/core/ledger.test.ts`: "after a failed write or fsync the ledger accepts nothing more" |
| L7. An invalid event is refused together with its batch. | `test/core/ledger.test.ts`: "an invalid event leaves the ledger as it was, and so does its whole batch" |
| L8. Recovery without a person's consent removes only an interrupted write, and records its hash and length. | `test/core/ledger.test.ts`: "cuts a torn last line, records what was cut, and nothing else" |
| L9. One writer at a time. | `test/core/lock.test.ts`: "a second open fails while the first is alive, in this process and in another" |
| L10. The lock of a dead owner is taken over by at most one process. | `test/core/lock.test.ts`: "of many processes racing for a stale lock exactly one wins" |
| L11. An owner that lost its lock, or whose file was changed by others, stops writing. | `test/core/lock.test.ts`: "an owner whose lock was taken away stops writing" |
| L12. A recorded event cannot be changed in memory. | `test/core/ledger.test.ts`: "a recorded event is independent of the caller's object and cannot be changed" |
| L13. Under a given head nothing in a chain can be changed, whichever events are redacted: the hash of a stub is recomputed like that of an event. That includes the type and the document of a hidden event. | `test/core/redaction.test.ts`: "property: no change anywhere survives, wherever the attacker stops recomputing" |
| L14. A ledger shorter than its recorded head is refused, by recovery too. | `test/core/ledger.test.ts`: "is refused by open, by read and by an ordinary recovery, and stays as it is" |
| L15. If a person accepts the loss, the ledger shows the person, the lost range and the old head. | `test/core/ledger.test.ts`: "is accepted when a person says so, and shows the lost range, the old head and the person" |
| L16. After a crash a command is in the ledger as a whole or not at all. | `test/core/commands.test.ts`: "property: after a cut at any byte it is there as a whole or not at all" |
| L17. A command is recorded once, also across restarts. | `test/core/commands.test.ts`: "counts once: a known key is refused, before and after a restart" |
| L18. An event names the document of its session or slug, and a caller cannot forget to name one. | `test/core/documents.test.ts`: "must be said where nothing tells it, and cannot be forgotten" |
| L19. The counts of `session.ended` are what the session recorded. | `test/core/documents.test.ts`: "cannot be dictated by the caller, and a ledger with other counts does not load" |
| L20. Whatever the kernel makes durable goes through the sync function of the caller. | `test/core/ledger.test.ts`: "everything the kernel makes durable goes through the sync function of the caller" |
| L21. Every takeover of a stale lock is recorded, whether by `open`, `recover` or `create`. If a later step fails, the stale lock is put back as it was; if the process dies, its own lock hands the trace on. | `test/core/lock.test.ts`: "every step after the takeover may fail or kill the process, and the evidence survives" |
| L22. A ledger without a readable head file is refused, by recovery too. | `test/core/ledger.test.ts`: "is refused by open, by read and by a recovery without consent to exactly this" |
| L23. If a person accepts that, every line is still verified, and the ledger shows the person and that its end is unproven. | `test/core/ledger.test.ts`: "is accepted when a person says so, and shows the person and the guarantee that was lost" |
| L24. The lock can be taken before anything is read. The check that follows covers every line, and if it fails, the lock stays until its owner gives it back. | `test/core/load.test.ts`: "is ours before a line was read, and a damaged last line is still found" |
| L25. A file read in pieces of any size gives the same events as the whole file, or the same refusal of the same line. | `test/core/load.test.ts`: "property: pieces of any size give what the whole file gives, cut or complete" |
| L26. A check in steps writes nothing before its last step, and that step records a takeover. | `test/core/load.test.ts`: "is written to by the last step only, which records the dead owner" |
| L27. Nobody gets a ledger whose lock was given back or lost during the check. | `test/core/load.test.ts`: "given back in the middle, it can never be opened, and the evidence of a dead owner is back" |
| L28. Whoever reads next to a writer gets a complete ledger, not the report that its end is missing. | `test/core/load.test.ts`: "next to a writer gives a complete ledger, although the head moves on" |
| L29. What a dead writer may have left in the page cache only is written again and synced before anybody sees it. After a sync that failed, another sync alone would prove nothing. | `test/core/ledger.test.ts`: "events the head does not name are written again before anybody sees them, and then the head names them" |
| L30. If the head cannot be updated, the append counts as failed. | `test/core/ledger.test.ts`: "a head that cannot be updated makes the append fail, although the events are durable" |
| L31. Nothing is written to a file that is not at its path any more, and nothing confirmed that was written while the file was moved, deleted or replaced. | `test/core/ledger.test.ts`: "an event is not confirmed if the file was changed during its write" |
| L32. A limit for the bytes of an append holds before the first byte is written. | `test/core/ledger.test.ts`: "an append above the limit is refused before the first byte, and the next one is accepted" |
| L33. A lock is taken over only if its owner is proven dead: its process is gone or a zombie, its number belongs to a process that started at another time, or the computer was started again since. Silence and clocks prove nothing. | `test/core/takeover.test.ts`: "is not taken for dead because the clock was moved" |
| L34. The lock of another computer is never taken over, and neither is one that nobody can read. The lock names its own file, so one that came with a copy of the folder is known as such. | `test/core/takeover.test.ts`: "START-04 the lock names its own file, so a copy is told from the original" |
| L35. Of processes that judge the same lock stale, in any order and with any of them killed on the way, at most one becomes the owner, and the next one needs no person. | `test/core/takeover.test.ts`: "several times: the next start needs no person, and the ledger names the dead" |
| L36. An owner notices the loss of its lock, writes and gives the lock back without opening a file, so a lack of descriptors stops none of it. | `test/core/lock.test.ts`: "LIFE-09 an owner writes and gives its lock back although no file can be opened any more" |
| L37. A recovery that a person has accepted needs nobody again, wherever it is killed after the ledger names the loss. | `test/core/ledger.test.ts`: "START-09 killed before the head was updated: the ledger already names the person and the loss, so it opens, and nobody is asked twice" |
| L38. A ledger whose events contradict each other does not open and is not recovered. It can still be read: every line is as it was written. | `test/core/documents.test.ts`: "is checked on load, even in a ledger with a perfect chain" |
| L39. A refused batch leaves nothing behind and costs no more than the batch. | `test/core/documents.test.ts`: "WRITER-15 leaves nothing behind, wherever in it the refusal comes: what follows is recorded as if it had never been there" |

## Handles

| Law | Test |
|---|---|
| H1. A handle is never drawn twice in a project. | `test/core/ids.test.ts`: "property: never repeats, even when the random source keeps returning old values" |
| H2. A handle has one meaning. | `test/core/ids.test.ts`: "the index keeps every issue of a handle and refuses a second meaning" |

## XML

| Law | Test |
|---|---|
| X1. Input is read as XML 1.0 in UTF-8 or refused; there are no document types and no entities besides the five predefined ones. | `test/core/xml.test.ts`: "property: a written tree reads back the same" |
| X2. Hostile input ends in an error, within the limits on size and depth. | `test/core/xml.test.ts`: "property: damaged input is refused or read, never crashes and never hangs" |

## Network

| Law | Test |
|---|---|
| N1. Only public addresses are contacted; the exception is an origin from the user's configuration. | `test/net/address.test.ts`: "property: IPv4 agrees with an independent block list, near every boundary too" |
| N2. The connection goes to the address that was checked. | `test/net/transport.test.ts`: "connects to the given address and names the host of the URL" |
| N3. Every redirect passes the same guard. | `test/net/fetch.test.ts`: "every redirect hop is checked again" |
| N4. Certificates are checked against the host of the URL, whatever the environment says. | `test/net/transport.test.ts`: "checks the certificate against the host of the URL, not against the address" |
| N5. "Not found" is said only when the server said it. Every other failure is `undetermined` with a reason. | `test/net/fetch.test.ts`: "every other failure is undetermined, with its reason and never as not_found" |
| N6. Private parameters and headers are not in any record, blob or cache entry. | `test/net/fetch.test.ts`: "are sent and never recorded, also when a redirect repeats them" |
| N7. Offline, nothing is sent and nothing is looked up. | `test/net/fetch.test.ts`: "offline: the cache or nothing" |
| N8. Size, time and the number of redirects and retries are bounded. | `test/net/fetch.test.ts`: "size limit counts received bytes, declared or not" |

## Project

| Law | Test |
|---|---|
| P1. No private field of the configuration reaches the ledger. | `test/project/settings.test.ts`: "no field marked private in the schema leaves a trace in the recorded form" |
| P2. No policy weakens the release rules built into the kernel. | `test/project/settings.test.ts`: "property: no valid policy weakens the floor" |
| P3. A project with a damaged ledger or invalid settings does not open and is left unchanged. | `test/project/project.test.ts`: "an invalid file leaves the project closed, unlocked and unchanged" |

## Registries

These checks read recorded responses and nothing else. The code that asks a registry online is the code that repeats the verdict in `verify`.

| Law | Proof |
|---|---|
| R1. A response counts only as the answer to a question the kernel asks: the exact URL, at the registry's own host. | `test/registry/answers.test.ts`: "an answer to a question worded otherwise, or given by another host, is not accepted" |
| R2. Silence never fails an entry: an error, a page for people or a 404 in somebody else's words is no answer. | `test/registry/identity.test.ts`: "property: silence of any registries never turns a genuine entry into a failure" |
| R3. `not_found` takes a "no" from every registry that would know such a work. Works that registries often miss are never reported as absent. | `test/registry/identity.test.ts`: "not found is said only when every registry that would know the work said no" |
| R4. A list that was cut is not a "no". | `test/registry/identity.test.ts`: "a title that DBLP finds too often is looked up with its author, and never called absent on a cut list" |
| R5. An identifier has to exist, and every identifier of an entry has to belong to the work it describes. | `test/registry/identity.test.ts`: "every identifier of the entry has to belong to the work" |
| R6. Only the publisher's notice or arXiv retracts a work. When registries disagree, that is the result. | `test/registry/status.test.ts`: "registries that disagree are reported as such, never as a retraction and never as clean" |
| R7. "Clean" takes an answer, and a notice of an unknown type is not clean. | `test/registry/status.test.ts`: "clean is said only when both registries said so" |
| R8. A retraction of another form of the work is a flag and does not retract the cited form. | `test/registry/status.test.ts`: "a notice on another form of the work is a flag: it does not retract the cited one" |
| R9. The registry that supplied the metadata of a source does not confirm them: that takes a second record. | `test/registry/source.test.ts`: "the registry that supplied the metadata does not confirm it: that takes a second record" |
| R10. The responses recorded with the checks of an entry give the same checks again. | `test/registry/entry.test.ts`: "property: its three checks are valid records, and with their responses alone verify gets the same" |
| R11. The same holds for a source. | `test/registry/source.test.ts`: "property: the same responses describe the same source" |
| R12. A file whose first pages show another work is refused, and one that shows too little is not accepted. | `test/registry/status.test.ts`: "the stamp of arXiv names the file, or the other file" |
| R13. What another host says after a redirect is not the word of the registry. Only doi.org hands on, by design. | `test/registry/answers.test.ts`: "what another host says after a redirect is not the word of the registry; only doi.org hands on by design" |
| R14. Which answer counts does not depend on the order in which they come. | `test/registry/answers.test.ts`: "property: which answer counts does not depend on the order in which they are read" |
| R15. Nothing is concluded while a question is open. | `test/registry/status.test.ts`: "nothing is concluded while a question is open" |
| R16. The DOI of another work is a conflict, also if both works have one title. | `test/registry/identity.test.ts`: "the DOI of another work with the same title is a conflict, whoever confirms the title" |
| R17. A record that names neither a title nor authors confirms nothing. | `test/registry/identity.test.ts`: "a DOI whose record names neither a title nor authors confirms nothing" |
| R18. A comment on a work, a reply to it and what belongs to it are other works. | `test/registry/title.test.ts`: "a reply bears the title of the article, and often its authors, but it is another work" |
| R19. A changed word or number is never taken for a slip. | `test/registry/title.test.ts`: "a changed word, number or numeral is never a variant" |
| R20. A word that begins with another letter can be a typo or another word, so nobody knows. | `test/registry/identity.test.ts`: "a letter that differs at the beginning of a word can be a typo or another word: nobody knows" |
| R21. A registry that lacks some authors does not convict the others, and does not confirm them. | `test/registry/names.test.ts`: "a registry that knows only some authors does not convict the others" |
| R22. The right people in another order are wrong only if two registries say so, and a copy of arXiv's list is no second one. | `test/registry/identity.test.ts`: "the right people in another order: publishers mix up lists, too, so that takes a second witness" |
| R23. Works of the last months are never called absent, because registries need time to index them. | `test/registry/identity.test.ts`: "registries need months to index a work, also when a new year has begun" |
| R24. A retraction that only the title of the record shows counts. | `test/registry/status.test.ts`: "a retraction that only the title shows is one, whatever the publisher filed" |
| R25. Of retractions and reinstatements the last one counts. | `test/registry/status.test.ts`: "of retractions and reinstatements the last one counts" |
| R26. An entry without a DOI is looked up for a retraction as well. The journal it names decides which version it cites, and a copy in a repository does not stand in for the article. | `test/registry/entry.test.ts`: "a copy in a repository does not stand in for a retracted article, also when nobody answers for the article" |
| R27. A title in a file counts as its heading, next to its author. A mention does not. | `test/registry/status.test.ts`: "a short title stands in the text of many works, so it has to be the heading, next to its author" |
| R28. A short DOI and one from before a journal moved count for the DOI that doi.org says they stand for. | `test/registry/identity.test.ts`: "a short DOI counts for the DOI behind it" |
| R29. A work is called absent only if a registry has the journal at all. | `test/registry/identity.test.ts`: "where no registry knows the journal, nobody can say that the work does not exist" |
| R30. An entry that names a journal cites the article there, also under the DOI of a preprint. | `test/registry/entry.test.ts`: "that names a journal cites the article there, also if its only identifier is the one of the preprint" |
| R31. Neither a title that was translated nor a work that has yet to appear is called absent. | `test/registry/identity.test.ts`: "a title that the author of the entry translated is not one that registries have" |
| R32. Identifiers in an entry without a title count for one work only if the registries link them or give them one title. | `test/registry/identity.test.ts`: "without a title nobody knows which of two works is cited" |
| R33. A source has no identifier of another work, not even as an alias. | `test/registry/source.test.ts`: "an identifier of another work than the rest of the candidate makes no source" |
| R34. A reference in which no title was found is compared with the registered title only if this title stands in its text. Otherwise the report says that the title is missing. | `test/registry/identity.test.ts`: "a printed reference whose title nobody could find in it is searched for the registered one" |
| R35. A preprint may be cited with the title and the authors of the version that is cited. | `test/registry/identity.test.ts`: "a preprint is cited with the authors that the cited version had" |

## Document

### The channel

| Law | Test |
|---|---|
| D1. One line is one claim of the grammar in `src/document/CM.md`, or it is refused with a reason. Nothing is repaired. | `test/document/cm.test.ts`: "everything outside the grammar is refused with a reason" |
| D2. A handle binds only if this history issued it before the claim. | `test/document/claims.test.ts`: "a handle counts only if this history issued it before the claim" |
| D44. A claim rests only on what the ledger held before it. | `test/document/replay.test.ts`: "a claim cannot be older than what it rests on, even if its handle was shown before" |
| D3. Nothing of another branch is visible, neither its fragments nor its claims. | `test/document/claims.test.ts`: "a claim of another branch is neither visible nor a premise" |
| D4. A command writes everything it checked in one append, or nothing. | `test/document/claims.test.ts`: "a section with one refused line is not recorded at all" |
| D43. Nothing is written before a person has confirmed a plan of this document in this history. A model confirms none, and the kernel only for a person who chose that. | `test/document/history.test.ts`: "only a plan of this document that a person confirmed in this history opens it for writing" |

### Quotations and numbers

| Law | Test |
|---|---|
| D5. An anchor fits exactly one place, literally, and cuts no word or number. | `test/document/text.test.ts`: "returns the only place whose text equals the anchor, up to whitespace" |
| D6. A quotation is the slice of the stored text at its place, never the words of the model. | `test/document/claims.test.ts`: "a quotation is the slice of the stored text, not the anchor of the model" |
| D7. A value is a whole number expression of the fragment, taken from the only place where it stands. | `test/document/value.test.ts`: "property: the result is a slice that spells the value, on number boundaries, and there is no other" |
| D8. No digit of a text escapes the comparison, in whatever script it is written, and nothing before a percent sign does. | `test/document/numbers.test.ts`: "property: no digit of a text escapes the tokens, and no percent sign" |
| D9. A typed number that is not in the evidence, or stands there only with another unit, rejects the claim. So does anything typed that changes an inserted value. | `test/document/claims.test.ts`: "what a hostile author writes is not bound" |
| D10. Whatever looks like a citation, a quotation or a mark of the kernel is refused in typed text. So is every word around a quotation. | `test/document/claims.test.ts`: "what a hostile author writes is not bound" |
| D54. Numbers that a reader takes for one are compared as one: a 1 and a 900 of the source do not support "1 900". | `test/document/numbers.test.ts`: "numbers that a reader takes for one are compared as one" |
| D55. Nobody gets a part of a number that the source groups by spaces: "4 686 lines" does not support "686 lines". | `test/document/numbers.test.ts`: "of a number that is grouped by spaces nobody gets a part" |
| D67. Nobody gets a part of a quantity: "half a million" supports no "1 million", "a tenth of one percent" no "1%", "a few hundred" no "100", and "2–3 million people" no "2 people". | `test/document/numbers.test.ts`: "nobody gets a part of a quantity: neither its magnitude, nor its unit, nor its whole number" |
| D94. A number that the source has with another unit, or without the one it has in the statement, says so: "20%" out of "top-20", "9 people" out of "9%". | `test/document/claims.test.ts`: "a number that its source has with another unit, or without one, says so" |
| D95. Words for a group are numbers: "a couple of corpora" needs a two in the source, "a score of corpora" a twenty. A score that measures something counts nothing. | `test/document/numbers.test.ts`: "a score of corpora, a score of large language models and a score of people" |
| D56. A number that typesetting has torn apart is still one: "10, 000 steps" supports "10,000 steps" and not "10 steps". | `test/document/numbers.test.ts`: "a number that typesetting has torn apart gives nobody its pieces" |
| D57. The number of a heading, a figure, a table or a citation mark counts nothing: nobody gets an 8 from "Figure 8". | `test/document/segment.test.ts`: "the numbers of headings, figures, tables and citation marks are no numbers of the source" |
| D66. What a page hides is said of every source that the same bytes are filed under, though they are extracted only once. | `test/document/history.test.ts`: "what a file hides is flagged for every source it is filed under, though nobody extracts it twice" |
| D59. What an extractor returns becomes evidence only after a check: ranges in order and inside the text, NFC, no control characters, in headings, too. | `test/document/segment.test.ts`: "what a worker returns is checked before it is used" |
| D53. The segmenter divides no number: half of "10 000" would be a number that the source does not state. | `test/document/segment.test.ts`: "no number is divided, or its halves would be numbers that the source does not state" |
| D52. A term of the glossary hides its own digits, and never a part of another word or number. | `test/document/numbers.test.ts`: "a term of the glossary hides its own digits, and never a part of another word or number" |
| D51. A person or a work named in plain words, as in "the study by Smith", passes only next to a citation of a work by that person. | `test/document/lint.test.ts`: "a work in plain words needs its author, too" |
| D11. Damage of a correct line in one place is caught by the check responsible for it. | `test/document/mutants.test.ts`: "every damaged line is caught by the check responsible for it" |
| D12. Quotations and anchors hold no more of a source than the policy allows. Retracted claims and earlier lines of the same command count. | `test/document/claims.test.ts`: "the total per source counts every passage once, also those of retracted claims and of the same command" |
| D45. An anchor that fits nowhere counts towards that limit, because it can hold the words of the source all the same. | `test/document/claims.test.ts`: "an anchor that is nowhere can still begin with the words of the source" |
| D33. Two lines that were accepted one by one do not form a citation together. | `test/document/claims.test.ts`: "property: two accepted lines never form a citation together" |
| D88. A line is whole. Its last words end a sentence, also in front of a marker, its first ones begin one, and it holds three sentences at most: it gets one question to the auditor and one mark. | `test/document/claims.test.ts`: "property: no accepted line goes on with the one before it, wherever its markers stand, and none holds more than three sentences" |
| D89. A number is no result if the agent had typed it into a command or a file before any command printed it, also as a cell of a table or on another branch. | `test/document/origins.test.ts`: "a number that the agent had typed before a command printed it is no result" |
| D90. If nothing but what the agent had made was in `work/` when commands computed a number, its data are the agent's own. A file from elsewhere counts only for the commands behind it, and one that is gone never. | `test/document/origins.test.ts`: "a number computed when work/ held nothing but what the agent had made comes from its own data" |
| D91. Whoever computes from the data of a person hears nothing of this, also if the agent writes the result down afterwards, cleans the file first or changes other lines of it. | `test/document/origins.test.ts`: "honest work needs no remark" |
| D92. A simulation is allowed. Its numbers need a signature that says where they come from, and one that leaves it out is not in force. | `test/document/origins.test.ts`: "a simulation is allowed, and a person signs its numbers for what they are" |
| D93. A passage with characters that turn the order of others, or that nobody sees, says so on every claim that rests on it, and a release waits for a person. | `../audit/test/verify/obligations.test.ts`: "a passage whose characters stand in another order than a person sees them is for a person, too" |
| D34. The query of a search is typed text like any other. | `test/document/claims.test.ts`: "the words of a search are typed by the agent, too, and stand in the text" |
| D46. So is the title of the document. | `test/document/build.test.ts`: "a title of the document that cites, quotes or bears a mark is not printed, and the report says why" |
| D40. A citation stays with the work it was made for, even if the same file is stored again as another work. | `test/document/history.test.ts`: "a file that is read again as another work leaves the earlier citations where they were" |
| D35. Nothing is quoted from a text that is not at hand. | `test/document/claims.test.ts`: "without its text nothing can be quoted from a source, and what was checked before stays checked" |

### Claims and labels

| Law | Test |
|---|---|
| D13. A model cannot reword a paraphrase that the checker rejected, by whatever command. Adding evidence does not reset the count. | `test/document/claims.test.ts`: "a rejected line cannot be reworded, by whatever tool" |
| D82. Nor can it try the same words on one passage after another, whatever their signs and capitals. | `test/document/claims.test.ts`: "the same words cannot be tried on one passage after another, whatever their signs and capitals" |
| D14. A failed binding check rejects a claim, and no decision of a person lifts it. | `test/document/label.test.ts`: "a failed binding check rejects, and no decision of a person changes that" |
| D15. A missing required check is `pending` and named, never a pass. | `test/document/label.test.ts`: "every missing required check leaves the claim pending and is named" |
| D16. No claim is verified without everything its kind requires. | `test/document/label.test.ts`: "exhaustive: over all abstract states no claim is verified without everything it needs" |
| D17. An inference is verified only if all its premises are verified, were recorded before it and have not changed since, and a person signed it. | `test/document/claims.test.ts`: "a premise that changes after the inference takes the inference down, signed or not" |
| D18. A circle of inferences never holds. | `test/document/claims.test.ts`: "a circle of inferences never holds: one of them is always older than its premise" |
| D19. A verdict or a signature counts for one version only, and a decision only from a person. | `test/document/claims.test.ts`: "a decision needs the hash of the version it is about, and a person" |
| D20. Only the kernel records deterministic results. | `test/document/claims.test.ts`: "a result somebody else calls deterministic does not count" |
| D21. An override lifts the one result the person saw. Another result needs another decision. | `test/document/claims.test.ts`: "missing source checks leave a claim pending, failed ones reject it, an override lifts one result" |
| D36. A verdict on a paraphrase counts only from the auditor of the session, with its prompt, during an audit. | `test/document/claims.test.ts`: "the auditor is the one of the session: verdicts of another one wait until he is back" |
| D47. Its pass counts when a completed audit has ended after it, its fail at once. | `test/document/claims.test.ts`: "a pass counts when an audit has come to its end, a fail at once" |
| D70. A share of planted errors that an auditor noticed never counts an honest statement, a question about a quotation, or a claim turned round that he had rejected as it was. | `test/document/probes.test.ts`: "a claim turned round does not count where the auditor rejects the claim itself" |
| D41. A signature lifts only the failed verdict that it names. A verdict the signer had not seen stays in force. | `test/document/claims.test.ts`: "a signature overrules the failed verdict that it names, and no other" |
| D96. No check compares the words of the author with evidence, so a person signs each of them before a release: statements, titles, and what a claim of absence says was not found. | `test/document/history.test.ts`: "nobody but a person answers for the author's own words: sentences, titles, and what is said to be absent" |
| D97. The signature under a claim of absence is bound to the searches that it names: with others it lapses, and no later event exchanges them. | `test/document/history.test.ts`: "a signature under a claim of absence is bound to its searches: another one, or one that changed, lets it lapse" |
| D68. A quotation is made of whole sentences of the source, and where that is not certain, it is none: beside abbreviations and labels, inside quotations and brackets, and behind a page or a column that breaks off. | `test/document/whole.test.ts`: "property: what counts as whole begins and ends with sentences that were put into the text" |
| D98. A sentence can end with the year of a citation or the number of a figure: "(Ji et al., 2023).", "see Eq. (5)." So it and the next one can be quoted, and a label behind them still cannot be left out. | `test/document/whole.test.ts`: "the year of a citation and the number of a figure are no labels, and a sentence ends behind them" |
| D69. A quotation that an older rule let pass counts no longer once the claims are checked again. | `test/document/claims.test.ts`: "a part of a sentence that an older kernel let pass is rejected as soon as the claims are checked again" |
| D78. Nothing that looks like a mark of the kernel can be typed: in other brackets or without them, letter by letter, with letters of another alphabet that look the same, or as a word of another language. | `test/document/lint.test.ts`: "nothing may look like a mark of the kernel, whatever its brackets, spelling, alphabet or language" |
| D79. Whoever really verified something can say so in a sentence. | `test/document/lint.test.ts`: "a writer who really verified something can say so" |
| D71. Nothing stands around a quotation but a full stop, and nothing is quoted from the record of a registry. | `test/document/claims.test.ts`: "nothing stands around a quotation in any language, not even the names of its authors" |
| D80. A verdict of the auditor belongs to a statement and its passages. Whoever writes both again, in another claim, with the marker in another place or from another copy of the paper, has asked nothing new. | `test/document/claims.test.ts`: "a verdict belongs to words and passages: whoever writes both again has asked nothing new" |
| D81. What passes after the auditor has rejected another statement on its passage, or the same words elsewhere, says so. Until the pass counts nothing is shown, and what was there before the rejection has nothing to explain. | `test/document/claims.test.ts`: "a statement that passes after the auditor has rejected another one on its passage, or the same words elsewhere, says so" |
| D83. A quotation that the auditor sees taken out of its context stays `verified`, because its words are exact. It says so, and a release waits for a person who has read the verdict and disagrees. | `test/document/history.test.ts`: "a quotation that the auditor sees taken out of its context stays verified, and waits for a person who disagrees with him" |
| D84. Where nobody has judged the context of a quotation, the review and the report say it. | `test/document/build.test.ts`: "the review counts the quotations whose context is in doubt and marks those that the auditor disputes, and the report names both" |
| D85. A signature on a title covers what stands under it. It lapses when somebody else writes there or takes something away, and a person who still has the old text on the screen cannot renew it. | `test/document/history.test.ts`: "a signature on a title covers what stands under it, and lapses when somebody else changes that" |
| D86. A release waits until a person has read the title of the document in a plan, whatever the policy says. | `test/document/history.test.ts`: "the title of the document waits until a person has read it in a plan, whatever the policy says" |
| D87. A quotation whose first words mean something in a sentence before it says so. "In this paper" and "it is known that" need no such sentence. | `test/document/whole.test.ts`: "a quotation points back if its first words mean something in a sentence before it" |
| D37. Nobody asks until the answer pleases: the first verdict of a verifier on a version counts, unless it failed for a technical reason. | `test/document/claims.test.ts`: "nobody asks until the answer pleases: the first verdict of a verifier counts, unless it failed for a technical reason" |
| D38. A retraction stays in force until a registry reports that it was reversed or a person lifts it. Silence does not undo it. | `test/document/claims.test.ts`: "a retraction stays in force until a registry reports that it was reversed" |
| D39. A result that another glossary led to counts as missing until the check has run again. | `test/document/claims.test.ts`: "a result that another glossary led to does not count, until the check has run again" |
| D48. So does a result that another policy led to. | `test/document/claims.test.ts`: "a result that other limits led to does not count in a session under new ones" |

### The document

| Law | Test |
|---|---|
| D22. A rejected claim is in no text. The report names it with the reason. | `test/document/build.test.ts`: "rejected claims are in no text, and the report names them with the reason" |
| D23. An unverified claim is not in the manuscript, unless a person accepted it by name. | `test/document/build.test.ts`: "unverified claims are marked in the review and absent from the manuscript, unless a person accepted them" |
| D24. Typed text cannot become a TeX command, and output is ASCII. | `test/document/latex.test.ts`: "property: output is ASCII, holds no command from outside the table, and reads back as the same text" |
| D25. A record of a registry cannot leave its BibTeX field. | `test/document/bibtex.test.ts`: "a hostile record cannot leave its field" |
| D26. A character without a LaTeX command is shown by its code and reported, never dropped. | `test/document/build.test.ts`: "a character without a LaTeX command goes through the fallback, is reported and flagged" |
| D27. A statement of absence says who answered, who did not, what was asked, and that the agent judged. | `test/document/build.test.ts`: "absence says who was asked, who did not answer, what was asked and who judged" |
| D72. Every query has a sentence of its own that says who was asked for it, and a search that is repeated counts once. | `test/document/model.test.ts`: "says of every query who answered and who did not, on which days, with which limits and how much" |
| D99. The report for people names the works that were read and are not cited, and first those of which a model found that they say the opposite of a sentence. | `../audit/test/report/report.test.ts`: "names the works that were read and not cited, first those that say the opposite of a sentence" |
| D73. Where evidence is shown, its words are one stretch of the source: a "not" between two parts of an anchor is printed. | `test/document/model.test.ts`: "the words of evidence are one stretch of the source, with what stands between two parts of an anchor" |
| D74. No statement stands under the title of another section, also if its own was refused. | `test/document/build.test.ts`: "a section whose title was refused has a heading all the same, so its text does not stand under the title above" |
| D75. The bibliography of the manuscript has nothing that the manuscript does not cite. | `test/document/build.test.ts`: "a work that only unproven statements cite is in the bibliography of the review, and the manuscript has nothing of it" |
| D76. What had failed before it was withdrawn or reworded is counted in the review and listed in the report. | `test/document/build.test.ts`: "what had failed before it was withdrawn or reworded is counted in the review, and the report has it with the reason" |
| D77. The report names what was read and not cited, and first the works that a verdict found to say the opposite. | `test/document/model.test.ts`: "names the works that were read and not cited, and first those that say the opposite of what was written" |
| D28. The redacted review holds no text of a closed source beyond the quoted words, and differs from the full one only in the appendix. | `test/document/build.test.ts`: "the full review shows the fragments, the redacted one only places, hashes and quoted words of a closed source" |
| D58. The heading of a section names a place: no more than 100 characters of it are kept, so no text of a source passes for a heading. | `test/document/segment.test.ts`: "a section is named and not quoted: a long heading is cut" |
| D60. The promises hold for a reader who sees only the built files and the stored texts. Whatever lines, revisions and decisions a history has, a claim cites only works it points at, quotes only a slice of the cited text, has no number (once verified) that its fragments lack, and brings no command of its own. | `test/document/promise.test.ts`: "whatever a hostile author writes, the files hold no foreign citation, quotation, number or command" |
| D61. A reference that somebody writes out is a citation in every common style: volume and pages, an abbreviated journal, a list of authors, the number of a patent. | `test/document/lint.test.ts`: "a reference that is written out in any common style is a citation" |
| D62. A sentence that cites nothing names no work: neither "the BERT paper" nor "a 2019 Nature study". | `test/document/lint.test.ts`: "a sentence that cites nothing names no work, neither by a name nor by a year" |
| D63. Without a quotation mark nothing looks like a quotation either: signs around several words, the marks by their names in HTML, TeX and speech, "(sic)", the `>` of quoted mail and the dash of a dialogue are refused. | `test/document/lint.test.ts`: "nothing else may set words off as somebody's own: signs around them, names of the marks, the dash of a dialogue" |
| D64. A Roman numeral supports nothing but itself: "phase III" is no evidence for "3 patients". | `test/document/numbers.test.ts`: "a Roman numeral supports nothing but itself, because it mostly names something" |
| D65. The complete text of a build is written down in the tests. So no change of it goes unnoticed, and one after a release needs a new version of the builder. | `test/document/golden.test.ts`: "with a claim of every kind and label, for the review, the redacted review and the manuscript" |
| D29. The same history gives the same bytes. | `test/document/build.test.ts`: "the same history gives the same bytes" |
| D30. A build does not destroy what somebody edited in `out/`. | `test/document/build.test.ts`: "edits outside the system are found, and a build keeps a copy of them" |
| D49. A build does not follow links out of `out/`. | `test/document/build.test.ts`: "a build follows no link: the folder behind it is not its own" |
| D31. Every recorded result about a claim, every fragment table and every build can be computed again offline, and a forged one is found. | `test/document/replay.test.ts`: "every recorded result, fragment table and file comes out again" |
| D32. Without the text of a source the re-run says so. It neither trusts nor accuses. | `test/document/replay.test.ts`: "without the text of a source its anchors, numbers, fragments and the full review stay open, and nothing differs" |
| D42. A history that lacks an event is reported by the re-run and does not stop it. | `test/document/replay.test.ts`: "a history that lacks something is reported, whatever is missing, and stops no reader" |
| D50. So is one with another value in it. What the re-run does not compare is listed in the test and below. | `test/document/replay.test.ts`: "a change of any value is reported, except of those that no document rests on" |

## Conversations with colleagues

The writer can ask another model (docs/agents/design.md, section 5). Its conversation is a session of its own beside the document: a history that asked for it covers it, and does not contain it.

| Law | Test |
|---|---|
| C1. A conversation is covered by the histories that asked for it and by no other, and is part of none. | `../audit/test/agents/took-part.test.ts`: "is one of the histories that asked, and of no other" |
| C2. Nothing in a conversation is a ground for a claim: no passage, no search, no handle, until the history of the document has it itself. | `../audit/test/agents/took-part.test.ts`: "gives no claim anything to rest on (AGENT-40, AGENT-54)" |
| C3. A label, and every byte of the document, is the same with a conversation and without it. | `../audit/test/agents/took-part.test.ts`: "changes no label, no obligation but that about the auditor, and no byte of the document (AGENT-45)" |
| C4. Whoever answered took part, by the family of the model that answered. A colleague that only failed did not. | `../audit/test/agents/took-part.test.ts`: "are all that did, each family once, and not those that failed (AGENT-44)" |
| C5. An auditor of the family of a colleague is no independent one, whoever wrote the sentences. | `../audit/test/agents/took-part.test.ts`: "make an auditor of their family no independent one, whoever wrote the sentences (AGENT-44)" |
| C6. What a colleague searched and read is in the paper's account of the search. | `../audit/test/agents/took-part.test.ts`: "is in the account of the search with everything it has looked for and read (AGENT-53)" |
| C7. A bundle shows every event of the conversations that its history asked for. | `../audit/test/agents/bundle.test.ts`: "shows every event of the conversations that its history asked for (AGENT-44)" |
| C8. An answered question without its conversation, or without who answered it, is a finding. | `../audit/test/agents/bundle.test.ts`: "cannot keep the shell of a conversation and hide who answered, or whose question it was" |
| C9. What agents wrote to each other is in a bundle only if somebody asked for it, and a passage of a closed work in it never. | `../audit/test/agents/bundle.test.ts`: "leaves out the words of agents and the passages in them, unless somebody asks, and those of a closed article always (AGENT-56)" |

## Files in work/

What the generator writes, and how a file that it may have made is told from one of the person (D-ORIGIN).

| Law | Test |
|---|---|
| O1. A path that is not a plain relative one reaches nothing, whoever sends it. | `test/workspace/folder.test.ts`: "WORK-14 a path that is no plain relative one reaches nothing, whoever sends it" |
| O2. No link is followed, also if it takes the place of a folder or a file between a check and its use. | `test/workspace/folder.test.ts`: "leads nowhere" |
| O3. Only regular files are read, and nothing waits for a pipe. | `test/workspace/folder.test.ts`: "WORK-13 a link, a folder and a pipe are no files, and a link to a folder is no way" |
| O4. A file with a second name is neither read nor replaced. | `test/workspace/folder.test.ts`: "WORK-09 a file with a second name is neither read nor replaced" |
| O5. The volume decides whether a file exists, and the folder decides what it is called. | `test/workspace/folder.test.ts`: "WORK-06 the volume decides whether a file is there, and the refusal names it as the folder lists it" |
| O6. A file is replaced as a whole, and only if it is still the one that was read. | `test/workspace/folder.test.ts`: "is not touched if it is not what was read" |
| O7. An edit is exact. Nothing is normalised, and if one edit is not certain none is made. | `test/workspace/edit.test.ts`: "an edit that is not certain changes nothing" |
| O8. A file is recognised by its content, whatever the name of the stored bytes. | `test/workspace/origin.test.ts`: "WORK-18 a file is recognised by its content, whatever the name of the stored bytes" |
| O9. A file passes as the person's only if a complete list shows that the agent cannot have made it. A change during a command, after a crash or in a lost part of the ledger is never a pass. | `test/workspace/origin.test.ts`: "WORK-05 (a) moved out of work/ while a command ran: nobody can say" |
| O10. A paper that lay in `library/` before the agent copied it can be imported. | `test/workspace/origin.test.ts`: "WORK-05 (d) a paper that was in library/ before the agent copied it passes, in both orders" |
| O11. A clock that was set back gives no file an excuse. | `test/workspace/origin.test.ts`: "WORK-05 a clock that was set back gives no file an excuse" |

What this cannot tell:

- An edit that a person makes in `work/` while a command runs is counted as one of the command.
- The time of a file (`ctime`) comes from the clock of the machine. Whoever sets the clock can give a file any time.
- The agent may describe its file to a person who then types it in elsewhere. Such a file has no trace here.

## Release

What bars a release follows from the ledger alone, so the gate and a verifier find the same (`docs/bundle-format.md`, 8.3).

| Law | Test |
|---|---|
| G1. A release waits for everything that nobody has settled, and for nothing else. | `../audit/test/verify/obligations.test.ts`: "nothing, if everything is checked, audited, read and signed" |
| G2. A document without a statement is no release. | `../audit/test/verify/obligations.test.ts`: "a document without a statement is no release, whatever its titles say" |
| G3. Every paraphrase needs a verdict of the auditor in office, also one that a person has signed. | `../audit/test/verify/obligations.test.ts`: "has to have judged every paraphrase as it stands, also one that a person has signed" |
| G4. A verdict from an audit that was cut off, or one about the technique, is none. | `../audit/test/verify/obligations.test.ts`: "has judged nothing if the audit was cut off, or if only the technique failed" |
| G5. An audit is complete only if every single claim has a verdict. Two results on one claim hide no other. | `../audit/test/verify/sample.test.ts`: "counts the last verdict on each statement: a second try is not a verdict on another one" |
| G6. An auditor that notices too little is accepted by a person or not at all. A share that nobody knows is below every limit. | `../audit/test/verify/obligations.test.ts`: "is weak below the limit of the policy, compared exactly, and without a single probe" |
| G7. Whether an auditor is of the family of the writer is asked for each claim. | `../audit/test/verify/obligations.test.ts`: "counts by statement: agents of several vendors may write one document" |
| G8. An unknown family is never taken for a different one. | `../audit/test/verify/obligations.test.ts`: "cannot be ruled out if either family is unknown; a person and a program have none" |
| G9. An answer about a retraction is as old as the oldest response behind it, whenever it was recorded. | `../audit/test/verify/obligations.test.ts`: "is as old as the oldest answer behind it: a cached one keeps its age" |
| G10. A person can accept that a registry was silent, but not that nobody asked it. | `../audit/test/verify/obligations.test.ts`: "that a registry kept to itself can be accepted by a person, one that nobody asked for cannot" |
| G11. An acceptance holds for one release and one finding, and only a person gives it. | `../audit/test/verify/obligations.test.ts`: "holds for this release and this finding, and only if a person said it" |
| G12. Nobody can accept away a missing decision or audit, or a session without a sandbox. | `../audit/test/verify/obligations.test.ts`: "covers no obligation that takes a decision, an audit or another document" |
| G13. Nobody chooses the sample, and it is never drawn again. | `../audit/test/verify/sample.test.ts`: "grows with another audit by the share of the first draw, and is never drawn again" |
| G14. A draw that the gate forgot bars the release. | `../audit/test/verify/sample.test.ts`: "is missed if the gate forgot to draw it" |
| G15. Every decision that changed a label or removed an obligation stands above the signature. | `../audit/test/verify/statement.test.ts`: "lists every word of the authors, everything kept without a verdict, and every signature with its decision" |
| G16. An answer about a retraction counts only for the names the work had when it was asked for. | `../audit/test/verify/obligations.test.ts`: "counts only for the names the work had when it was asked for" |

## Architecture

| Law | Test |
|---|---|
| A1. Packages import only what their layer allows; network access is in `kernel/net` and `providers`, processes are started in `workers` and CLI providers. | `../../tools/architecture.test.ts`: "every source file keeps to its layer" |
| A2. The kernel has at most 8000 lines. | `../../tools/architecture.test.ts`: "the kernel stays within" |

## What these laws do not cover

- **A forged ledger.** The kernel holds no secret. Whoever can write to `.keraia/` can build a new, valid chain with a matching head. The sandbox has to keep agents out, and a bundle says so.
- **Power loss on macOS under Bun, unless the caller helps.** macOS empties the cache of a drive only on `fcntl(F_FULLFSYNC)`. Node calls it for `fsyncSync`, so the default is right there, and on Linux `fsync` is enough. Bun 1.4.4 calls plain `fsync` or `fdatasync` for `fsyncSync`, `fdatasyncSync` and `FileHandle.sync`, and nothing at all for `appendFileSync` with `flush`. Files opened with `O_SYNC` or `O_DSYNC` are no way around it: a write returns in about 0.05 ms, a real flush takes about 2 ms. We found no other way through `node:*` (system calls intercepted and writes timed on 2026-12-23).

  So the CLI and the server must pass their own `sync` in `Runtime` when they run on Bun under macOS, to `initProject`, `Ledger.open` and `Ledger.recover` alike:

  ```ts
  const { fcntl } = dlopen("libSystem.B.dylib", { fcntl: { args: ["int", "int"], returns: "int" } }).symbols; // bun:ffi
  const sync = (fd: number) => { if (fcntl(fd, 51 /* F_FULLFSYNC */) === -1) throw new Error("F_FULLFSYNC failed"); };
  Ledger.open(paths.ledger, { runtime: { ...systemRuntime, sync } });
  ```

  Observed with it: no plain `fsync` is left, and an append takes about 2.5 ms instead of 0.07 ms. Without it a killed process still loses nothing, but a power loss can take acknowledged events. The ledger then refuses to load as `truncated`, and a person can accept the loss with `recover` (L14, L15).
- **The HTTP cache.** It is derived data and always uses the default sync.
- **Free space for recovery.** `recover` writes a new copy of the ledger before it replaces the old one, so it needs as much free space as the ledger is large.
- **An end that was cut together with the head file.** The head file is the only proof that no events are missing at the end. If it is gone as well, a person can accept the ledger as it is (L23), but nobody can tell whether it was longer. A head that names another event than the ledger has is not damage but evidence against the ledger, and `recover` never accepts it.
- **Other machines.** The lock names its computer, and nobody takes it over from another one. That is all it can do: on a shared or synchronized folder two computers may not see each other's lock in time. A project folder must not be opened on two machines. If it happens, a writer notices changes to the file before it appends, and a forked chain does not load.
- **A recycled PID without a `Host`.** Node cannot ask macOS when another process started or which computer this is. The kernel alone then knows only the name of the computer, and reports a stale lock whose PID is in use again as held; the file `ledger.lock` has to be removed by hand. A program that can ask passes a `Host` in the runtime, as the server does (`packages/server/src/start/host.ts`). Programs that use one ledger should do the same.
- **What a sentence means.** The checks of the document kernel prove where words and numbers come from, not that the sentence uses them rightly. A number can stand next to the wrong quantity, two numbers can be swapped, and a true quotation can mislead without its context. That is why a paraphrase is `unverified` until a model of another family or a person has judged it.
- **Copied wording.** A paraphrase may repeat its source word for word without saying so. D-QUOTE-LEN counts quotations and anchors, not the text around them.
- **What the re-run does not compare.** The selectors of fragments, the inputs of checks, the classes of blobs, and the profile and targets of a build. `verify` has to compare the first two with the blobs themselves.
- **Units that one side leaves out.** Where a fragment has a number without a unit, a claim may add one: "20%" passes on evidence that says "top-20". The other way round, "9 people" passes on "9%", because "people" is in no dictionary of units. "3 M" with a space is the number 3, since "M" alone can mean anything. The statement then has the flag `unit_differs` (D94), but nothing stops it. A value marker does not have this gap.
- **What the stored text has lost.** The kernel compares with the text that an extractor or a registry gave. Where raised digits were lowered there ("5 × 106" for 5 × 10⁶), quotations and inserted values have the same flaw.
- **Quantities made of two numbers.** A range, a ratio, a product or a sum in words ("1 in 900", "3 days and 5 hours") passes if the source has both numbers, and each of its numbers is supported on its own: "10 patients" passes on "one patient in ten". So do spellings that mix words and digits, such as "twenty 5 percent". In a table whose numbers are grouped by plain spaces every group counts as a number, because it looks like a column.
- **Quantities without a numeral.** "Most", "several", "a majority" or "none" are no numbers for D-NUM, and neither is "a pair of", "scores of" or "a couple corpora" without "of". The auditor has to judge them.
- **Number words in other languages.** They are read in English only. Documents in other languages get the flag `numerals_unchecked`.
- **Unknown shapes.** D-LINT-CITE and the disguised digits are lists of known shapes. A number in parentheses directly behind a word ("helps(12)") passes, because `open(2)` looks the same. In English the closed set of characters limits what can be tried; in other languages it is wider. A name in brackets without a year, "(Smith)", passes, because nothing distinguishes it from "(Adam)", the optimizer. So does a name as a plain subject, "Smith shows", which reads like "Llama shows", and a title without quotation marks, "The paper Attention Is All You Need". Next to a citation of another work "the BERT paper" passes, too, because the kernel does not know what a cited work is called. Words that only claim to be literal, such as "in their own words", are left to the auditor. Phrases that only a person or a work can stand in are caught (D51).
- **What the neighbours of a quotation say.** A whole sentence can be taken back by the one before or behind it ("The following claims are wrong."). Only a judge can notice it, so the auditor is shown the neighbours (D83), and without his answer the review says that nobody has looked (D84). An "it" or "they" has a flag at the beginning of a quotation and none further on, and only in English.
- **What a line holds.** Three sentences can hold any number of statements, and one behind an abbreviation or an initial is not counted. A line may end in an abbreviation such as "et al.", and the next one may begin with a marker.
- **Where a number comes from.** Numbers are compared as they are written: a script that joins "97" and ".3", or multiplies 0.973 by 100, has not typed 97.3. The kernel does not know what a command has read. So one file from elsewhere in `work/` is enough for all later commands, whether they used it or not, while numbers that were computed from `library/` alone count as the agent's own data. A process that outlives its command and writes a file afterwards leaves one that looks as if it came from elsewhere. A person sees the commands and can look into them.
- **What a sentence is.** The rule for whole sentences knows stops, abbreviations and labels, not grammar. A heading that the extractor took for text and that ends with a full stop passes for a sentence. What a page left open two pages before is forgotten. Languages without full stops, such as Thai, can only be paraphrased. Where a script has no capitals, as in Hindi, Arabic and Georgian, a small letter does not show that a sentence goes on, so one can seem to end behind an abbreviation.
- **The version of Unicode.** Letter classes (`\p{…}`) come from the runtime. Bun 1.4.4 and Node 26.12, on which the tests ran, both have Unicode 17. Another version could classify a new character differently. Whitespace is a list of its own.
- **TeX itself.** The tests prove the bytes of the `.tex` files, and none of them runs TeX. On 2026-12-23 a document with hostile text was compiled by hand with pdfLaTeX, XeLaTeX and LuaLaTeX (TinyTeX v2026.12.04) and with Tectonic 0.17.0: no errors, and nothing of the text was executed. Every character of the table was set once. XeLaTeX and LuaLaTeX with their default font leave out the cedilla under D, E and H ("Ḑ", "Ȩ", "Ḩ") and say so only in the log.
- **Words of a source that say "verified".** The report shows them, because they are in the source. A reader tells them from a label by the place, the typeface and the words "Labels stand alone in their column". Whoever hears the page has the place only: a label is the heading of its article, and no text from outside is in one.
- **The look of the report in every browser.** On 2026-12-23 it was looked at in headless Chromium at 1280 and 390 pixels, in dark mode and in print, and nothing was wider than the window at 1280, 390 and 320 pixels. No test repeats that. A browser that does not know `light-dark()` shows it without colours. The words carry the meaning, so nothing is lost.
- **Combining marks of a later Unicode.** `\p{M}` is the one class in the report that grows with new versions of Unicode. A report with a letter that has five marks, the fifth of them new, could differ between two runtimes. The verifier then reports `report_differs` for a sound bundle.
- **What registries do not know.** D-ID and D-RETRACT repeat what registries said on a date. A false record that two of them share passes, and OpenAlex takes most of its records from Crossref, so the two agree more often than independent witnesses would. A pass of D-RETRACT means that no notice was registered.
- **Records without authors.** Crossref has works whose authors were never filed. If no other registry has them, invented authors pass with the flag `authors_incomplete`.
- **The place of a work.** A journal or conference that does not fit is a flag (`venue_differs`), because every registry abbreviates in its own way.
- **Differences of a few letters in names and titles.** They pass with a flag, because registries themselves contain such slips. How often this lets an error through is measured in `packages/sources/test/corpus.test.ts`.
- **A part of a conversation that is hidden.** The verifier wants the question and somebody who answered it, or the pause that says nobody did (C8). If two models of different families answered in one conversation, and only one of them is hidden, it notices this only where nothing else explains hidden events.
- **Models that a person asked elsewhere.** A sentence that somebody got from another program and typed in has no trace of its author here, so no family of that model is held against an auditor.
- **A bundle that somebody wrote anew from beginning to end.** It passes, by design: every hash can be computed by everybody. Case LIMIT-01 of the corpus is such a bundle, and the answer names this limit next to every pass. Whoever kept an earlier digest notices it.
- **Mistakes that the kernel makes twice.** The verifier uses the functions that made the checks, so a wrong rule gives the same wrong result again. The vectors in `conformance/` and a verifier in another language are for that.

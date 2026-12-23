<!-- SPDX-License-Identifier: CC-BY-4.0 -->
# The audit bundle

An audit bundle is one file that lets somebody who has neither the project nor its model check how a document came about: which sources were read, what every sentence rests on, what was checked and with which result, and what a person decided. The check needs no network and no model.

This document is the format. Together with its annexes and the files named here it is meant to be enough to write a verifier without looking at the code of Keraia. Where a program and this document disagree, the program is wrong.

| | |
|---|---|
| Format versions | `bundle@1.0` for `check-bib`, `bundle@1.1` for `draft` and `release` |
| [Annex A](bundle-format/claims.md) | claims, their checks, labels, the document |
| [Annex B](bundle-format/registries.md) | checks from the answers of registries |
| [Annex C](bundle-format/build.md) | the LaTeX files of a build |
| [Annex D](bundle-format/interfaces.md) | interfaces inside Keraia; not part of the format |
| `schema/` | JSON Schemas of every event and of the files `head.json`, `excluded.jsonl` and the answer of a verifier |
| `conformance/` | test vectors, tables, and the corpus of damage |

**must** marks what a bundle or a verifier has to do. Notes that begin with *Why* bind nobody.

## 1. Terms and bytes

- **Ledger**: the list of all events of a project, each with the hash of the one before. **Chain**: the ledger as a bundle has it, where some events are *stubs* that show only their header.
- **Full event**: one that is no stub. **Blob**: a file that is named by the SHA-256 of its bytes. **BlobRef**: `{sha256, class}`, for some classes with `sources`.
- **Profile**: `check-bib` (the check of a bibliography), `draft`, `release`.
- **This document**: the document a bundle of the profiles draft and release is about. Its **history** is that of the session `document.branch` in `head.json` (A.2).

**JCS** is the JSON Canonicalization Scheme (RFC 8785), here with less to go wrong: numbers are integers from -(2^53-1) to 2^53-1 and are written without fraction, exponent or `-0`; there are no lone surrogates; keys are sorted by UTF-16 code units; strings are not normalised; arrays and objects are nested at most 100 deep. A text in which an object has a key twice is never canonical, whatever a parser makes of it. Fractions are decimal strings. `conformance/vectors/jcs.json`.

**Hashes** are SHA-256, written as `sha256:` and 64 small hexadecimal digits. "The hash of an object" is that of its JCS in UTF-8.

**Text** is UTF-8 without a byte order mark. A **code point** is a Unicode scalar value; offsets count them from 0 and exclude the end. Classes, normalisation and case follow Unicode 17.0; `conformance/tables/unicode.json` has them for languages with another version. Patterns are regular expressions of ECMAScript 2024 with their flags; `$` without `m` matches only at the end, never before a final U+000A.

**JSON Lines**: every line is the JCS of one value followed by U+000A. There are no empty lines and no other line ends, and the last line ends with U+000A, too.

**The basic rule.** Every byte of a bundle follows from its chain, its blobs, and the four choices in `head.json` (profile, release, branch, `included`). A verifier makes the files again and compares bytes. *Why:* what nobody can compute, nobody checks, and people read the readable files and not the ledger.

## 2. The archive

A bundle is a folder in a ZIP archive that is written in exactly one way, so equal contents are equal archives:

- One top folder, `‹name›/`; every entry is a file below it. The name matches `/^[a-z0-9][a-z0-9.-]{0,99}$/`. There are no entries for folders.
- Entries are sorted by the bytes of their names, in the local part and in the central directory alike, without gaps and without anything before, between or behind.
- Method 0 (stored). No ZIP64, no encryption, no data descriptors, no extra fields, no comments. At most 65,534 entries and 4,294,967,294 bytes.
- In both headers: version needed 20, flags 0, method 0, time 0, date `0x0021` (1980-01-01), CRC-32, both sizes, length of the name, length of extra 0. In the central directory also: version made by 20, comment length 0, disk 0, internal and external attributes 0, offset of the local header.
- End record: disk numbers 0, both counts, size and offset of the central directory, comment length 0.

**An archive is valid exactly if it is, byte for byte, what this section makes of its entries.** A verifier may check this while it reads: the first local header stands at offset 0, every next one where the content before it ends, the central directory behind the last, the end record behind that and at the end of the file, and every field has the one value it may have. Sizes in headers are compared with the size of the file before anything is allocated.

*Why:* two programs that read a ZIP file in different ways can see different files in it. Here nothing is left to read differently.

The folder in the archive is the bundle; the archive is only its package. A verifier must also accept a folder on disk with the same files. There it takes only plain files and folders, follows no links (`special_file`), and ignores the name of the folder. An archive that somebody unpacked and packed again is `not_canonical`; its folder may be fine, and its digest is unchanged.

**File name.** `‹slug›-‹d›.keraia-bundle.zip` for a release, `‹slug›-draft-‹d›.keraia-bundle.zip` for a draft, `check-bib-‹d›.keraia-bundle.zip` for a bibliography, where ‹d› is the first six hexadecimal digits of the digest (section 3) and the slug is cut to 60 characters. The top folder has the same name without `.zip`. A verifier draws no conclusion from names.

**Names in the folder** consist of segments of `A-Z a-z 0-9 . _ -`, divided by `/`; no segment is empty, `.` or `..`, and a name has at most 200 bytes (`unsafe_name`). No two names are equal, also without regard to case, and none is the beginning of another one as a folder (`duplicate_name`). Only the names of sections 3 and 4 are allowed (`unknown_file`), and those marked as required have to be there (`missing_file`).

`conformance/vectors/container.json` has a small archive.

## 3. The bag

The folder is a BagIt 1.0 bag (RFC 8493) without `fetch.txt`. Its tag files have exactly this content (`bad_tag_file` otherwise):

`bagit.txt`
```
BagIt-Version: 1.0
Tag-File-Character-Encoding: UTF-8
```

`bag-info.txt`
```
Bag-Software-Agent: keraia-kernel/‹version›
Bagging-Date: ‹date›
External-Identifier: ‹hash›
Payload-Oxum: ‹bytes›.‹files›
```

- *version*: `actor.version` of the last full event with an actor of the kind `kernel`.
- *date*: the first ten characters of `ts` of the last event of the chain.
- *hash*: `document.hash` of `head.json`; for `check-bib` `bibliography.file`.
- *bytes* and *files*: sum of the sizes and number of the files below `data/`.

`manifest-sha256.txt` has one line `‹64 hexadecimal digits›  ‹name›` for every file below `data/`, with two spaces, sorted by the bytes of the name. `tagmanifest-sha256.txt` has the same for `bag-info.txt`, `bagit.txt` and `manifest-sha256.txt`. Every line of these files ends with U+000A. All four are required.

**The digest of a bundle** is the hash of the file `tagmanifest-sha256.txt`. It covers every byte of the bundle and does not depend on the package. Whoever wants to be able to prove later which bundle was passed on keeps this value, or the hash and position of the head; nothing in the bundle itself can replace that (section 14).

## 4. The payload

All names are below `data/`.

| Name | Content |
|---|---|
| `ledger/events.jsonl` | the chain (section 5); required |
| `ledger/head.json` | what the bundle is about (5.5); required |
| `report.html` | the report for people (section 10); required |
| `ro-crate-metadata.json` | description for repositories (4.3); required |
| `‹kind›.jsonl` | full events by kind (4.1) |
| `excluded.jsonl` | blobs that are named and not included (7.3) |
| `blobs/sha256/‹2 digits›/‹62 digits›` | blobs, named by the hash of the stored bytes |
| `document/…` | the document as files (4.2); not for `check-bib` |

### 4.1 Derived files

Each has the full events of some types, in the order of the ledger. A line is the event without `v`, `prev` and `command`, as JCS. A file that would have no line does not exist.

| File | Types |
|---|---|
| `settings.jsonl` | `project.initialized`, `config.recorded`, `policy.recorded`, `glossary.updated` |
| `bibliography.jsonl` | `bibliography.recorded` |
| `plans.jsonl` | `document.created`, `document.branch_selected`, `plan.recorded`, `plan.confirmed` |
| `sources.jsonl` | `search.performed`, `source.registered`, `source.merged`, `snapshot.stored`, `snapshot.extracted`, `bibkey.assigned` |
| `fragments.jsonl` | `fragments.segmented` |
| `claims.jsonl` | `claim.asserted`, `claim.revised`, `claim.retracted`, `claim.parked`, `claim.escalated` |
| `checks.jsonl` | `check.recorded` |
| `probes.jsonl` | `audit.started`, `probe.recorded`, `audit.completed` |
| `decisions.jsonl` | `human.decided` |
| `releases.jsonl` | `release.started`, `release.gated`, `release.sampled`, `release.signed` |

They are for reading, for `grep` and for simple programs. A verifier compares them and takes nothing from them.

### 4.2 The document

Copies of blobs of the event `document.built` with the ID `document.build` in `head.json`: `document/ir.json` (its `ir`), `document/build-report.json` (its `report`), and `document/‹path›` for every entry of `files` whose blob is in the bundle. Paths match `/^(?:sections\/)?[a-z0-9-]+\.(?:tex|bib|sty)$/`.

`review.tex` holds the evidence in full and is missing if one of the texts may not be passed on; `review-redacted.tex` is then what a reader has.

### 4.3 `ro-crate-metadata.json`

The JCS, without a line end, of an RO-Crate 1.3 description:

```
{"@context": "https://w3id.org/ro/crate/1.3/context",
 "@graph": [
   {"@id": "ro-crate-metadata.json", "@type": "CreativeWork", "about": {"@id": "./"}, "conformsTo": {"@id": "https://w3id.org/ro/crate/1.3"}},
   {"@id": "./", "@type": "Dataset", "conformsTo": {"@id": "https://w3id.org/keraia/bundle/‹major.minor›"},
    "name": …, "description": …, "datePublished": ‹date of bag-info.txt›, "identifier": ‹External-Identifier of bag-info.txt›, "license": …,
    "mainEntity": {"@id": "report.html"}, "hasPart": [{"@id": …}, …]},
   ‹one entity for each part›]}
```

- `name`: `‹title of the IR› (audit bundle)`, `‹title of the IR› (audit bundle of a draft)`, or `Check of a bibliography (audit bundle)`.
- `description`: `Record of how this document was made and checked. A verifier for the format of the bundle repeats the checks without a network and without a model.`; for a draft with ` It is a draft: nobody has signed it.` behind it; for `check-bib` `Record of a check of a bibliography against registries. A verifier for the format of the bundle repeats the check without a network.`
- `license`: `No license is stated for the bundle as a whole. Texts of sources stand under the licenses that are recorded with them in the ledger.`
- Parts are all files of the payload outside of `blobs/` except `ro-crate-metadata.json`, sorted by name, then `blobs/` if there is a blob. A file is `{"@id": ‹name›, "@type": "File", "encodingFormat": ‹type›}` with the type by the ending: `application/json`, `application/jsonl`, `text/html`, `application/x-tex` for `.tex` and `.sty`, `application/x-bibtex`. The folder is `{"@id": "blobs/", "@type": "Dataset", "name": "Blobs, named by their SHA-256"}`.

## 5. The ledger

### 5.1 Lines

`ledger/events.jsonl` has every event of the project from event 0 up to the head, each on one line, as a full event or as a stub. A full event is an object with these keys and no others; `schema/events/‹type›.json` is the schema of each type.

| Key | Meaning |
|---|---|
| `v` | `1` |
| `seq` | position, from 0 without gaps |
| `prev` | `hash` of the event before; for event 0 the SHA-256 of the 16 bytes `keraia:ledger:v1` |
| `type` | type of the event |
| `doc` | 32 hexadecimal digits, the ID of the document the event belongs to, or `null` |
| `id` | ULID of the event |
| `ts` | UTC time, `YYYY-MM-DDTHH:MM:SS.sssZ` |
| `session` | ULID of the session; absent if it belongs to none |
| `actor` | who caused it: `kernel`, `model`, `tool` or `human`, with details |
| `command` | absent, or `{key, fingerprint, index, count}`: it is number `index` of the `count` events of one command |
| `data` | payload |
| `hash` | see below |

### 5.2 Hashes

```
body = SHA-256(JCS({actor, command, data, id, session, ts}))     command and session only if the event has them
hash = SHA-256(JCS({v, seq, prev, type, doc, body}))
```

A reader computes both for every full event. A line has to be the JCS of its value. `conformance/vectors/chain.json` has chains and their forgeries.

### 5.3 Stubs

```
{"body":"sha256:…","doc":…,"hash":"sha256:…","prev":"sha256:…","redacted":true,"seq":…,"type":"…","v":1}
```

A stub takes the place of an event that the bundle does not disclose. A reader computes `hash` from the other fields. So a stub shows truthfully which type of event it hides and of which document, and nothing else. `ledger.recovered` and `ledger.lock_recovered` are never stubs.

### 5.4 What full events say about each other

Beyond their schemas, full events of a chain must agree. `conformance/vectors/chain.json` has cases for the layer `records`. A stub is no reason to refuse what depends on it, unless this section says so.

1. **Beginning.** Event 0 is `project.initialized`, and there is no other. `kind` is `check-bib` for this profile and `project` for the others.
2. **Documents.** The slug in `data.document` belongs to one `doc`, and every `doc` to one slug. All events of a session have the `doc` of the session. The first full event of a session names its document in `data.document`, except for the events of 6.3.
3. **Project events** (`project.initialized`, `config.recorded`, `policy.recorded`, `glossary.updated`, `bibliography.recorded`, `ledger.*`) have `doc: null`.
4. **Commands.** The events of one command follow each other directly; `key`, `fingerprint` and `count` are equal, and `index` counts from 0 to `count` - 1. No key occurs in two commands. Where some of them are stubs, there has to be room for exactly the missing ones between the full ones and up to the next full event that belongs to no part of it. A command is never cut by the end of the chain; one that is counts as broken at its first full event.
5. **Counts.** `session.ended.counts` is what the full events of this session before it contain: `events` all, `claims` those of the type `claim.asserted`, `checks` those of the type `check.recorded` by verdict. Without `session` it counts the events without a session. A full `session.ended` therefore proves that no event of its session before it is hidden.
6. **Settings.** `config.recorded.hash` and `policy.recorded.hash` are the hashes of the objects next to them.

### 5.5 `ledger/head.json`

The JCS, without a line end, of an object with the schema `schema/entities/BundleHead.json`:

| Key | Value |
|---|---|
| `format` | `bundle@1.0` for `check-bib`, else `bundle@1.1` |
| `profile` | `check-bib`, `draft` or `release` |
| `head` | `{seq, hash}` of the last line of the chain |
| `algorithms` | every algorithm named by a full event, sorted by code units, each once: `check.recorded.algorithm`, `fragments.segmented.segmenter`, `bibliography.recorded.parser`, the values of `algorithms` in `session.started` and `document.built` |
| `report` | version of the report, `report@1` in these format versions |
| `guarantees` | `{id, entries, sha256}`: the list `guarantees@1` of what is promised and what is not, and the hash of `entries` |
| `bibliography` | `check-bib`: `{id, file, format}` of the one `bibliography.recorded` |
| `document` | `{slug, id, hash, build, branch}`: the slug, its `doc`, `ir.sha256`, `build` and `branch` of the `document.built` below |
| `release` | profile `release`: the `release` of the last `release.signed`, and `signed`, the hash of this event |
| `sandbox` | `active`, `partly` or `none`: whether all, some or none of the full `session.started` of the history have `sandbox.active: true` |
| `included` | `{chat, modelTraffic, work}`: whether the person asked for the content of these private blobs |

The `document.built` is, for a release, the one whose `build` the `release.signed` names; for a draft the last one of the branch in the chain.

A verifier computes everything but `profile`, `release.id`, `document.branch` and `included` from the chain, and the format and the report from the profile. What differs, or cannot be computed because the chain has no such build or signature, is `wrong_head`. The list of guarantees is constant; `guarantees@1` is printed in section 9.5.

## 6. What is hidden

### 6.1 Which events are full

For the profile `check-bib` all. For the others:

1. Event 0, `glossary.updated`, `ledger.recovered`, `ledger.lock_recovered`.
2. All events of the sessions in the history of the document, each session up to its limit (A.2), and all events of the conversations that this history asked for. A conversation is a session whose `session.branched` has `asked`; the history asked for it if the `tool.called` with this invocation is in the history. Its own events have no limit.
3. All events with the `doc` of this document and without a session, except the probes and the end of an audit whose `audit.started` is not in the history, and other events that are only about claims of a hidden session.
4. `document.created` and `document.branch_selected` of this document.
5. `config.recorded` and `policy.recorded` that a full event names.
6. **Everything that is known about the sources of the document**, whoever caused it. A source belongs to the document if a full event names it, or if it is an alias or a merge of such a source. For these sources: `source.registered`, `source.merged`, `snapshot.stored`, `snapshot.extracted`, `fragments.segmented`, `bibkey.assigned`, and `check.recorded` about the source, its snapshots or the file.
7. Everything a full event refers to (6.2).
8. **What the numbers of a full audit are counted from** (8.1): the `M-SUPPORT-AUDIT` results between `audit.started` and `audit.completed` about its claims, and from the history of the session of each such result (A.2) the `session.started` and `session.branched` and the `M-SUPPORT-CHECK` results about the same version. *Why:* an audit belongs to every branch that goes on from a point behind its beginning. Such a branch may have left the session of the results while the audit ran, and if somebody switched to another branch, the results stand in a session of that one. Where they are not in the history, they decide nothing (A.9).

Rules 5 to 8 are applied until nothing is added.

All others are stubs. The glossary belongs to the project and decides checks of every document, so its terms are always disclosed. An exporter must refuse if an event of rule 6 would become a stub. *Why:* a retraction that another document found first would otherwise vanish, and no verifier could notice, because a stub does not say which source it is about.

**What a verifier can see.** `stub_not_allowed`:

- a stub in a bundle of the profile `check-bib`;
- a stub of `project.initialized`, `glossary.updated`, `ledger.recovered`, `ledger.lock_recovered`, `document.created` or `document.branch_selected` of this document;
- a stub with the `doc` of this document, unless the beginning of another branch stands before it or is it, or the history has left a session before it. That is so if a session of the lineage (A.2), other than the branch itself, has full events and no `session.ended` in the history, and the stub stands behind the last event that the history has of it. The beginning of another branch is a `session.started` or `session.branched` with the same `doc` that is a stub, or whose session is neither in the lineage nor a conversation that the history asked for. *Why:* only the events of another branch of this document have a reason to be hidden.

It counts all stubs by type and by document (this one, another one, none), gives these numbers in its answer, and the report prints them (`hidden_events`).

### 6.2 References

What a full event refers to has to stand in the chain as a full event, before the event that refers to it. If it does not: `refers_to_hidden` if a stub of a type that could define it stands before, else `refers_to_nothing`.

| Field | Defined by |
|---|---|
| `config`, `policy` of a session or a build | `config.recorded`, `policy.recorded` with this hash |
| `continues.session`, `parent`; `session` of an event, except for 6.3 | `session.started` or `session.branched` |
| `document.built.branch`, `document.submitted.branch`, `document.branch_selected.branch` | the same |
| a plan | `plan.recorded` |
| a claim version `{claim, version}`; a premise; `supersedes`; the target of a handle `c:` | `claim.asserted` for version 1, `claim.revised` for the others |
| a fragment | `fragments.segmented` |
| a trace | `search.performed` |
| a snapshot | `snapshot.stored` |
| a source of a snapshot, of a merge, of a key or of a check | `source.registered`, in `source` or `aliases` |
| `human.decided.on`, `replaces`, `against`; decisions in `release.signed` | the event with this hash; `check.recorded` for `against` |
| `model.requested.inputs` | `input.received` with this hash |
| `asked` of `session.branched` and `input.received` | `tool.called` with this invocation |
| `method.call` and `call` | `model.requested` |
| an audit, a release, an escalation | `audit.started`, `release.started`, `escalation.raised` |
| `{bibliography, entry}` | `bibliography.recorded` with more than `entry` entries; `count` is the number of entries in the blob |
| the target `s:` of a handle | nothing: a candidate need not have been read |

A `tool.called` with `tool: "ask_colleague"` whose `tool.completed` is in the history of the document was answered, and the conversation has to be there: the first full `input.received` with this invocation in `asked` stands in a conversation that this history asked for (6.1, rule 2), and between it and the `tool.completed` stands a full `model.responded` or `session.paused` of the same session. If not, that is `refers_to_hidden` at the `tool.completed`. *Why:* otherwise an exporter could hide that a model of the auditor's family took part.

### 6.3 Shared facts

The events of rule 6 may name a session of another document. Its `session.started` is then hidden, and this is no `refers_to_hidden`. Such a session has no counts in the bundle, and its events count for no history of a claim.

### 6.4 Complete or not

- `check-bib`: the last event is `session.ended` without `session`; if it is missing, `no_closing_event` *breaks*; events behind it: `events_after_end`.
- `release`: the chain ends with the last event of the command that wrote `release.signed` (with the event itself, if it has no command). Anything behind it: `events_after_end`. *Why:* the same release then always gives the same bundle.
- `draft`: if the session at the head of the branch has no `session.ended`, `no_closing_event` *opens*: the ledger may have been cut, and nothing says so. For a release this holds only if there are stubs with the `doc` of this document.
- Every `ledger.recovered` with `lost` is told as `events_lost`: acknowledged events are gone, and a person accepted it. One with `unprovenEnd` *opens* as `unproven_end`.

## 7. Blobs

### 7.1 Names and salts

A blob has the name of the SHA-256 of its stored bytes (`wrong_blob` otherwise). Blobs of the classes `chat`, `work` and `model_traffic` are stored as 16 random bytes followed by the content; the hash covers both, and a reader skips the 16 bytes. Those of the classes `public` and `source_text` are stored as they are. `conformance/vectors/blobs.json`.

*Why:* the hashes of private texts stand in the ledger and thus in every bundle. The plain hash of a short text would tell it to anybody who tries a list of likely ones.

### 7.2 Which blobs are included

Every BlobRef in a full event names a blob. The bundle has each blob once, or a line in `excluded.jsonl` for it, never both and never neither (`blob_missing`, `wrong_exclusion`), and no other blob (`blob_not_named`).

| Class | Included |
|---|---|
| `public` | always |
| `source_text` | if it may be passed on |
| `chat` | with `included.chat` |
| `work` | with `included.work` |
| `model_traffic` | with `included.modelTraffic`, and if the texts of all its `sources` may be passed on |

If a hash is named with several classes or sources, all of them have to allow it.

**May be passed on.** A `source_text` blob that `snapshot.stored`, `snapshot.extracted` or `fragments.segmented` names belongs to one snapshot: the `redistributable` of this snapshot decides. Any other one (a file of a build, model traffic) names sources: each of them needs at least one snapshot, and all of its snapshots need `redistributable: true`. For a snapshot it counts what the last `snapshot.stored` for its hash says.

`redistributable: true` is only allowed with a `license.spdx` that stands in `release.full_snapshot_licenses` of a policy in the bundle (`may_not_be_shared` otherwise, also for a blob that is included against this section).

### 7.3 `excluded.jsonl`

One line `{"blob": ‹BlobRef›, "reason": …}` for each blob that is named and not included, sorted by hash. The reference is that of the first full event that names the blob, in the order of its keys in JCS. The reason is `not_selected` for the private classes that nobody asked for, and `not_redistributable` for text that may not be passed on.

A missing `source_text` blob *opens* the step `blobs` as `text_not_included`; a private one is only told by the file.

## 8. Audit and release

### 8.1 Audits

For every full `audit.started` with an `audit.completed` the numbers are computed again (`counts_differ`):

- Its **checks** are the `M-SUPPORT-AUDIT` results between the two events whose claim version is in `claims`, whoever gave them; for each claim the last one. `verdicts` counts them.
- Its **probes** are the `probe.recorded` with this `audit`. Those count that are not of the kind `opposite` or `context`, have no `control`, and, if their kind turns a claim round (`verdicts.TURNED`), are not `of` a claim with the check `fail` in this audit: there the altered statement may be the true one. `probes.total` is the number of those that count, and `probes.caught` how many of them have the verdict `fail`.
- `controls` has the same two numbers, as `total` and `failed`, for the probes with `control: true`. It is absent if there are none.
- `outcome` is `completed` exactly if there is a check for every claim and the probes of any kind but `opposite`, controls included, are not fewer than `audit.started.probes`.
- `gap.checkerPassed` counts the claims with a check here for which an `M-SUPPORT-CHECK` with `pass` was recorded for the same version before `audit.completed`, in the history of the session of the check; `gap.auditorFailed` those of them that failed here.
- `probes.low` and `probes.high` are the interval of 8.7 for the recorded `caught` and `total` (`interval_differs`), whether or not those are right.

**The auditor in office** of a history is `roles.auditor` with `prompts.auditor` of its session. The **catch rate** of a document adds up the probes that count of all audits of this document with outcome `completed` in the history by this auditor (A.9). If the model that answered in them changed, only those count in which the last model answered; the model of an audit is the actor of the first event in it that is a verdict without a technical reason on one of its claims, or a probe that is not `inconclusive`.

### 8.2 The gate and the signature

A bundle of the profile `release` has to satisfy all of this. "Before" is before `release.signed`. If there is no `release.gated` before it, that is `gate_not_ready`, and of 8.2 to 8.6 only the first two rows are looked at besides.

| Condition | Otherwise |
|---|---|
| The chain has only one `release.signed` for `release.id` (without any there is no `head.json`, 5.5) | `signed_twice` |
| Its actor is a person | `not_signed_by_person` |
| The last `release.gated` of this release before it has the outcome `ready` and no obligations | `gate_not_ready` |
| It is at least 0 and at most 24 hours older than the signature | `gate_expired` |
| `ir` and `build` are equal in both, and are those of a `document.built` of the profile `release` before the gate | `gate_of_other_build` |
| Between this gate and the signature there is no claim event, `human.decided`, check, `source.*`, `snapshot.*`, `glossary.updated` or audit of this history that would change the IR, a label, a flag or the statement, all with the time of the gate | `changed_after_gate` |
| Obligations: see 8.3 | |
| The statement is the one of 8.4 | `statement_differs` |

### 8.3 Obligations

The conditions of a release. A verifier computes them at the position of `release.signed`. Equal obligations count once. *To be accepted* means that the table says so and that a `human.decided` of a person with `decision: "acknowledge"` for this release has an `obligation` equal to the one that is found. An obligation that stays open gives the finding of the last column; but `acknowledgement_not_valid` if such a decision before the last gate has an obligation with the same `code`, `claim`, `source`, `flag` and `check`, whatever else it says.

| Obligation | Condition | Settled by | Otherwise |
|---|---|---|---|
| `pending_check`, `unverified_claim` | no claim of the IR has the label `pending`; none has the label `unverified`, but for an inference without a `sign` in force the next row applies instead. A `rejected` claim is none of these: it is in no text | a decision | `unresolved_claim` |
| `unsigned_inference`, `unsigned_digits`, `unsigned_authorial`, `unsigned_absence` | a `sign` in force (A.10) stands under every inference with the label `unverified`, every claim with the label `authorial`, titles included, and every claim of absence with the label `verified`. Annex C.9 says which code a claim gets, with its `origins` | a decision | `unsigned_claim` |
| `disputed_quote` | no quotation that is `verified` has a `fail` as the verdict of the auditor (A.9), unless a `sign` in force names it in `against` | a decision, or another statement | `unsigned_claim` |
| `document_empty` | at least one claim of the IR that is no title has another label than `rejected` | another statement | `unresolved_claim` |
| `unsigned_plan` | the title of the document stands word for word, as the question or as the title of a section, in a plan of it that a person has confirmed, or that a `sign_plan` of a person is for; else with the `plan` of `document.created`. And with `human.sign_plan`: a `sign_plan` for the plan in force; else with this `plan` | a decision | `plan_not_signed` |
| `audit_missing` | with an auditor: every paraphrase that is not `rejected` has a verdict of the auditor in office (A.9) without a technical reason, and a `pass` from an audit that ended as `completed`. Left out are paraphrases of which too little of a source was read for any verdict to count (A.10): nobody asks about them. One obligation, with the `count` | another audit | `audit_missing` |
| `sample_unreviewed` | every claim of the sample (8.6) has a decision in force on the drawn version, or has a later version or was retracted; and no draw is due that was not recorded, else with the `count` of the claims it would take | a decision | `sample_unreviewed`; for a draw that is due `sample_differs` |
| `weak_auditor` | if a claim is `verified[M]`: the catch rate is not below `probes.min_catch_rate`; without a probe there is no rate, and the condition is not met. Compared exactly: caught · 10^k ≥ rate as a whole number · total | accepted, with `probes` | `weak_auditor` |
| `same_family_auditor` | for each claim that is `verified[M]`: the model whose verdict counts and every model that wrote a version of this very claim are of known and different families. A person and an auditor that is a `tool` have no family. A model that answered in a conversation with a colleague that the history asked for counts for every claim, because nobody can tell which sentences it has influenced. One obligation, with the `count` of the claims for which this does not hold | accepted, and only if the policy says `allow_marked` | `same_family_auditor` |
| `flag_unresolved` | no claim has the flag `concern`, `other_version_retracted` or `hidden_text`, unless it is `rejected` or `accepted_unverified` | accepted, with claim and flag | `flag_unresolved` |
| `check_inconclusive` | no result about a source that the label of such a claim rests on (A.10) is `inconclusive`, unless an `override` lifts it. A D-RETRACT of a source that does not meet the next condition is left to that one, accepted or not. It names the source of an `unverified_claim` once for all claims, with check and reason | a decision on each of the claims, or another result | `flag_unresolved` |
| `retraction_unchecked` | every source with a DOI or an arXiv ID, among its aliases too, that a claim cites which is not `rejected` has a D-RETRACT that is not `inconclusive` for silence (`offline`, `timeout`, `registry_unavailable`, `text_unavailable`) and is at most 24 hours away from the gate, before or after it; so are all `fetch.at` of its `responses`: a cached answer keeps its age. It stands behind the event that gave the source the last of its names: the first `source.registered` of the source, a later one with an alias that the one before does not have, or a `source.merged` into it. *Why:* nobody was asked about a name that came later, and a notice may stand under that one alone. One such check is enough. The `reason` is that of the last D-RETRACT within the 24 hours and behind that event | accepted, with source, check and reason. Without a reason nobody was asked, and that cannot be accepted | `retraction_unchecked` |
| `sandbox_missing` | every `session.started` of the history has `sandbox.active: true`: one obligation, with the `count` of those that have not. And no text that a claim of the document rests on has `unsandboxed` in its `snapshot.extracted`, unless a later one without it has the same text and structure, or the claim is accepted as unverified: one obligation for each such `source` | nothing | `sandbox_missing` |

*Why families are compared by claim:* agents of several vendors may write one document. An auditor of the family of one of them is independent of the others. A correction leaves most of a sentence as it was, so every version of a claim counts and not only the last one.

### 8.4 The statement

`release.signed.statement` lists what the person takes responsibility for. A verifier computes it from the events before `release.signed` and compares each list as a set. A decision is *in force* if it is the last `human.decided` on this claim version that is no `override`. "In the document" means in the IR.

| List | Members |
|---|---|
| `authorial` | claims in the document with the label `authorial` |
| `acceptedUnverified` | claims in the document with the label `accepted_unverified` |
| `signed` | claims in the document with a `sign` without `against` in force, whether the label needed it or not; with `origins` of the decision, if it has them |
| `signedAgainstAuditor` | claims in the document with a `sign` with `against` in force; with `against` and `reason` of the decision |
| `overrides` | the `override`s that lift a result of a source of a claim in the document |
| `acknowledged` | every obligation that was accepted (8.3), with the decision |
| `rejected` | claims with the label `rejected`, as in `document.built.labels` |
| `retracted` | claims of this history that a person took out with `retract` |
| `webSources` | for each source with a `url:` ID that a claim in the document rests on: the address that was read in the end and the time, for each snapshot that is used |
| `glossaryTerms` | each term of the glossary in force that covers, in the typed text of a claim in the document, a number that its check would not have accepted with an empty glossary; with these claims |
| `signedPlan` | the last `sign_plan` for the plan in force, if the policy asks for it; else the first `sign_plan` for a plan with the title of the document, if no person has confirmed such a plan; else absent |

For `glossaryTerms` the numbers are the tokens and rows of the sentence (A.4, A.6) that do not lie inside one inserted value: for an authorial claim all of them, for the others those for which A.8 finds a problem when nothing is masked. A term covers a number if this term alone masks a code point of it. If several terms cover the same number, all are listed.

**What the signature covers.** `release.signed` names the hash of the IR, the build and the statement. The build names every file by its hash, the policy and the algorithms. The event stands in the chain behind everything it rests on, so its hash covers the whole history. It is the record of a decision, with the name of an account on a computer. **It is no cryptographic signature and proves nothing about who made it.**

### 8.5 The auditor in the report

A catch rate is the share of made-up distortions that this auditor noticed. It is no rate of errors on real sentences. Report and answer give it with the interval of 8.7, the number of probes, the model and family, whether the family is only declared, and the gap.

### 8.6 The sample: `sample@1`

A release has at least one `release.sampled` (`sample_differs` for everything here).

- **Population** of a draw: the claim versions of the IR at this position with the label `verified[M]`, in the order of the document, without those that are in the population of an earlier draw of the same release. If it is empty, there is no draw, and none is needed.
- **Seed**: the hash of the JCS array `[‹hash of the last audit.completed before the event whose audit.started is one of this document in the history›, ‹hash of the IR›]`. *Why:* nobody can choose it without running another audit, which leaves a trace.
- **First draw**: the size is k = max(1, `human.sample_size`). The key of a claim is the hash of the JCS array `[seed, claim, version]`. The claims with the k smallest keys are drawn, or all if there are fewer.
- **Later draws** of the same release have the size ⌈n · s / p⌉, at least 1, where n is the size of their population, and s and p are the sizes of the first draw and of its population. The keys are made in the same way.
- `claims` lists the drawn ones in the order of the population.
- Every `release.sampled` of the release has to be the draw that follows at its position. Ages (`retraction_unchecked`) are measured from the time of this event or from that of the gate; it is enough if one of the two gives it.

The sample of a release is the union of all its draws in the history. Nothing is ever removed.

While `audit_missing` or `retraction_unchecked` (8.3) is open, nothing is drawn. *Why:* the first draw sets the share for all later ones. If a registry or the auditor is silent, only a few claims may be `verified[M]`; a draw that takes all of these would make a person read all the others, too, as soon as the answers are there.

### 8.7 Bounds

All numbers are exact; a program with floating-point arithmetic gets the last digit wrong. Shares are steps of 1/10,000, always written with four decimals: `0.0952`, `0.0000`, `1.0000`.

- P(x, n, p) = Σ for i from 0 to x of C(n, i) · p^i · (1-p)^(n-i).
- **Upper bound** U(x, n, a): 1 if x = n, else the smallest step p with P(x, n, p) ≤ a.
- **Interval** of x caught in n: high = U(x, n, 1/40), low = 1 - U(n-x, n, 1/40). Without probes 0.0000 and 1.0000. With more than 10,000 probes nothing is computed, and `interval_differs` opens. This is the 95% interval of Clopper and Pearson, rounded outwards.
- **Residual error** of the sample: with e claims whose decision in force is a `reject`, `retract` or `request_revision`, or that got another version after the draw, among n that were reviewed: U(e, n, 1/20). Report and answer say: "with 95% confidence at most ‹bound› of the statements that only the auditor confirmed are errors that this person would find". Nothing was reviewed: no bound.

`conformance/vectors/statistics.json` has draws, intervals and bounds.

## 9. Verification

### 9.1 Order

First the version: if `data/ledger/head.json` can be read and its `format` is `bundle@` with a version this verifier does not know (section 13), it refuses with exit code 3, whatever else is wrong. Then the steps in this order. After a failure of `container`, `manifest` or `chain` nothing behind it is computed; those steps are `not_checked` with the reason `not_reached`. Other failures end nothing: a reader wants to know all of them.

| Step | What is compared | Not applicable to |
|---|---|---|
| `container` | archive or folder, names, limits (2, 12) | |
| `manifest` | hashes and tag files (3) | |
| `chain` | lines, hashes, links, 5.4, `head.json` (5) | |
| `redaction` | stubs and references (6.1 to 6.3) | |
| `completeness` | the end of the chain (6.4) | |
| `blobs` | blobs and `excluded.jsonl` (7) | |
| `derived` | derived files, `document/`, `ro-crate-metadata.json` (4) | |
| `registries` | D-ID, D-RETRACT, D-VERSION, D-SNAPSHOT-ID, D-WEB-ID, D-ORIGIN of every full event | |
| `claims` | content of every claim version, fragments, checks of class D about claims | check-bib |
| `labels` | the labels of every full `document.built`, and the decisions behind them | check-bib |
| `document` | IR, build report and files of every full `document.built` with known algorithms; the last one of a draft against the head | check-bib |
| `release` | 8.2 to 8.6 | check-bib, draft |
| `statistics` | 8.1 | check-bib |
| `report` | `report.html` (10) | |
| `input` | the checked file (11.1) | without `--input`; draft, release |
| `online` | the registries today (11.2) | without `--online` |

### 9.2 Outcomes

A step is `failed` if one of its findings *breaks*; else `consistency_only` if one *opens*; else `passed`. `not_applicable` means that there is nothing to do, `not_checked` that there was, and this program did not do it. The `reason` is the code of the first finding with the effect that decided. A program that cannot do a step must say `not_checked`; the exit code is then at least 2.

### 9.3 Findings

*b* breaks, *o* opens, *t* tells.

| Step | Code | | When |
|---|---|---|---|
| container | `not_an_archive` | b | no end record, no central directory, or an offset or size outside of the file |
| | `not_canonical` | b | an archive that is not what section 2 writes |
| | `unsafe_name`, `duplicate_name`, `unknown_file`, `missing_file` | b | section 2, names |
| | `special_file` | b | a link, pipe, socket or device in a folder |
| | `limit_exceeded` | b | section 12 |
| manifest | `bad_tag_file` | b | a tag file whose bytes are not those of section 3 |
| | `file_not_listed`, `file_missing`, `hash_mismatch` | b | manifest against files |
| chain | `bad_line` | b | no U+000A at the end, an empty line, invalid UTF-8, a byte order mark, or no JSON object |
| | `not_jcs` | b | the line is not the JCS of its value |
| | `schema` | b | a type or a field that this version of the format does not have, or a value it does not allow |
| | `wrong_position`, `broken_link`, `wrong_hash` | b | `seq`; `prev`; `hash`, also 5.4 rule 6 |
| | `wrong_document`, `broken_command`, `wrong_counts` | b | 5.4: rules 1 to 3; 4; 5 |
| | `wrong_head` | b | 5.5 |
| redaction | `stub_not_allowed` | b | 6.1 |
| | `refers_to_hidden`, `refers_to_nothing` | b | 6.2 |
| | `hidden_events` | t | once, if there are stubs |
| completeness | `no_closing_event` | b, o | 6.4 |
| | `events_after_end` | b | 6.4 |
| | `unproven_end`; `events_lost` | o; t | 6.4 |
| blobs | `blob_missing`, `wrong_blob`, `blob_not_named`, `wrong_exclusion`, `may_not_be_shared` | b | 7 |
| | `text_not_included` | o | a `source_text` blob is left out |
| derived | `file_differs` | b | a file of section 4 that is not what the chain gives, or is there or missing against it |
| registries, claims | `check_differs` | b | the recorded result is not the one that the rule gives |
| | `other_algorithm` | o | an algorithm this verifier does not have |
| registries | `check_missing` | b | an entry of a bibliography does not have exactly one D-ID, D-RETRACT and D-VERSION |
| | `response_missing` | o | the body of an answer is not in the bundle, so a result cannot be derived |
| claims | `content_differs` | b | `ir`, `evidence`, `premises`, `traces` or `line` of a version is not what its `cm` gives (A.3) |
| | `fragments_differ`, `selector_differs` | b | the record of `fragments.segmented`, or its blob of selectors, is not what the text gives (A.7); the first also if no `snapshot.stored` of the snapshot, or no `snapshot.extracted` with this text from it, stands before |
| | `text_missing` | o | a text is not there; what can be compared without it agrees |
| labels | `label_differs` | b | A.10 |
| | `decision_not_valid` | b | a `human.decided` whose actor is no person; a decision about a claim whose `on` is not the event of its claim version, whose `against` breaks the rule in A.10, or an `override` whose `observed` result no check of the kernel before it has for this source, or for one that was merged into it |
| | `other_algorithm` | o | `label` in `document.built.algorithms` is unknown |
| document | `document_differs` | b | the IR is not that of the history; for a draft also: IR or labels at the head differ from the last build |
| | `build_differs` | b | the report or a file of a build is not what Annex C gives, or `targets`, `policy` or the list of files |
| | `text_missing`, `other_algorithm` | o | a file needs a text that is not there; another builder |
| release | the codes of 8.2, 8.3, 8.6 | b | |
| statistics | `counts_differ`, `interval_differs` | b | 8.1; the second opens above 10,000 probes (8.7) |
| report | `report_differs` | b | 10 |
| | `other_renderer` | o | this verifier cannot make the report |
| input | `other_file`, `entries_differ` | b | 11.1 |
| | `parser_missing` | o | 11.1 |
| online | `contradiction` | b | 11.2 |
| | `new_information`; `no_answer` | t; o | 11.2 |

**D-WEB-ID** and **D-ORIGIN** belong to `registries`. The first is derived as in B.15. D-ORIGIN depends on times of the file system that no event records: a verifier compares only this. With `included.work`, a `pass` differs if the content of the checked file is that of a `workspace.written` or `workspace.observed` before it. Without, nothing is compared, and this is no finding.

Checks of models (class M) are never repeated. A verifier checks only that they count by the rules of A.9.

### 9.4 Exit codes

| Code | Meaning |
|---|---|
| 0 | Every step passed or is not applicable. Everything that can be computed was computed and agrees. |
| 1 | Something is broken: a step failed. Something that is no bundle at all gives 1 as well. |
| 2 | Nothing is broken, but at least one step is `consistency_only` or `not_checked`. |
| 3 | No verdict: a newer format, wrong arguments, a file that cannot be opened, or a defect of the verifier. |

2 must never be printed as success, and 3 never as a result about the bundle. A crash must not end with 0, 1 or 2.

### 9.5 What a success means

The list `guarantees@1` stands in every `head.json`. For each promise an answer says how far it was checked, from the steps it rests on:

| Promise | Steps |
|---|---|
| G1 no invented citation, page or quotation | `container`, `manifest`, `chain`, `redaction`, `blobs`, `registries`, `claims`, `document` |
| G2 numbers and units | `chain`, `blobs`, `claims` |
| G3 every paraphrase has a status and a measured auditor | `chain`, `redaction`, `labels`, `statistics` |
| G4 what is unconfirmed is marked | `chain`, `claims`, `labels`, `document`, `release` |
| G5 anybody can repeat the check | all but `input` and `online` |
| G6 every verifier gives the same result | those in which an algorithm can be unknown: `registries`, `claims`, `labels`, `document`, `report` |

`broken` if one of the steps failed; else `not_checked` if all of them are `not_checked`; else `consistency` if one is `consistency_only` or `not_checked`; else `full`. `because` names the steps that kept it from `full`. For `check-bib` G1 to G4 are about documents and are left out. An ID that a verifier does not know has the status `unknown`.

The entries whose kind is `non_claim` are the `limits` of the answer. **They must be shown next to every success**, above all NC-OPERATOR: hashes and signatures here are records without a secret, so whoever writes a whole new history and seals it gets a bundle that passes.

### 9.6 The answer as JSON

`schema/entities/VerifyReport.json` for the exit codes 0 to 2, `VerifyRefusal.json` for 3. Findings stand in the order of the steps, inside a step by position in the ledger, then by path, then by code. At most 100 findings of one code are listed; `omitted` has the number of the others. The texts in `detail` are for people. Two verifiers that know the same algorithms agree in everything but `verifier`, `detail`, and the choice of `reason` where several findings have the same effect.

Names, URLs and texts in an answer come from the bundle and are untrusted: a program that prints them removes control characters first.

## 10. The report

`report.html` is one file for people. It is made from the chain, the blobs and `head.json` and nothing else, without the clock, the language or the time zone of the computer. A verifier makes it again and compares the bytes.

It must

- be HTML in UTF-8 without scripts, forms, frames, external resources and event handlers, and with a `Content-Security-Policy` in a `meta` element that forbids them; links lead only to `https:`, `http:` and places in the file;
- show every text from the ledger as text: escaped, control and direction characters made visible;
- say in the first lines the profile, for a draft the word "Draft", the title, the hash of the document or of the checked file, the head, and who signed, when;
- print the whole list of guarantees, the limits as prominently as the promises, and the sentence that a completely rewritten bundle passes;
- show every claim with its label, class, flags and evidence, and mark what is not verified by words and not only by colour;
- name the works that were read and are not cited, those first that a verdict found to say the opposite (Annex C, `uncited`);
- show rejected and retracted claims with their reasons, overrides, claims signed against the auditor, and everything that was acknowledged;
- give the catch rate and the interval, the number of probes, the gap, the sample, the residual error, whether family and model of the auditor are known, and the sandbox;
- list the blobs that are not included with the reasons, the hidden events by type and document, every loss (`events_lost`, `unproven_end`), and every algorithm.

The report contains no result of `verify`, because it is made before anybody has verified, and says how to run a verifier. The exact text belongs to the renderer. In the format versions of this document it is `report@1`; a change of one of its bytes is a new renderer and needs a new format version. A verifier without it answers `other_renderer`.

## 11. With more than the bundle

### 11.1 The checked file

`check-bib` with `--input ‹file›`: the hash of the file has to be `bibliography.file` (`other_file`). If the verifier has the `parser` named in `bibliography.recorded`, it parses the file again and compares the entries, `count`, `citeKeys` and `problems` (`entries_differ`); if not, `parser_missing`. Without this option nothing says that the entries are those of somebody's file, and an answer says so.

### 11.2 Online

`--online` sends the identifiers and titles of the document to registries. It must not happen without being asked for. For every source or entry whose D-ID or D-RETRACT is recorded, the questions of Annex B are asked again:

- `contradiction`: what was recorded cannot have been true. A DOI that was recorded as existing does not exist at its agency and has no record at Crossref or DataCite; or the registry gives a retraction or withdrawal with a date before that of the recorded answer, and the recorded answer lacks it.
- `new_information`: another result that is explained by time: a notice with a date on or after that of the recorded answer or without one, another title, a new version.
- `no_answer`: silence.

A new result never changes the other steps.

### 11.3 Own copies

A verifier may accept files with texts that the bundle may not carry. A file counts as a missing blob if its hash is that of the blob; the result of the text extraction counts if it was made by the same extractor with the same parameters (`snapshot.extracted.extractor`) from a file whose hash is that of the snapshot, and if its hash is the recorded one. Then the affected checks are repeated, and `text_not_included` and `text_missing` go for them. Files with other hashes are ignored and named.

## 12. Limits

A bundle comes from anywhere. A verifier must not write outside of a folder of its own, must not follow a link, must not run anything from the bundle, must not connect to a network without `--online`, and must not allocate memory or time by a number it has read. A bundle above one of these limits is `limit_exceeded`, and an exporter must not write one:

| | Limit |
|---|---|
| archive | 4,294,967,294 bytes, 65,534 files |
| name | 200 bytes |
| `ledger/events.jsonl` | 1 GiB, 2,000,000 lines |
| line of a JSON Lines file | 8 MiB |
| any other JSON file or JSON blob that is parsed | 64 MiB |
| depth of JSON | 100 |
| text of a source, body of an answer | 64 MiB |
| `report.html` | 256 MiB |

Depth, size and number are checked before a parser sees the bytes. Blobs that no check needs are only hashed and may be as large as the archive allows. XML in answers (Annex B) is read without a DTD. XML with other entities than the five predefined ones and numeric ones, with more than 20,000,000 UTF-16 units, or nested deeper than 100 elements is unreadable: that makes an answer silent (B.7) and does not break the bundle.

Patterns of the annexes are applied to hostile text. An implementation with a backtracking engine must bound the time of a check; a check that runs out of time is a defect of the verifier (exit code 3) and no result.

## 13. Versions

- The version is `bundle@‹major›.‹minor›`. Everything a verifier computes belongs to it: names, algorithms, the report, the list of findings.
- **A verifier for 1.M accepts every 1.N with N ≤ M and gives the result that a verifier for 1.N gives.** For 1.N with N > M, and for another major version, it answers with exit code 3 and `unsupported_version`, never with another verdict.
- A new minor version may add event types, optional fields, files, algorithms, checks, findings and limits. It never changes the meaning of something old: what a rule computes is bound to the version of the algorithm, and an algorithm keeps its name only as long as its results stay the same.
- A new major version is for everything else. A published version is never taken back or changed. Corrections of this text that change no result may be made at any time; the rest needs a new version.
- `head.json` names the lowest version that has the profile. A writer must not claim a lower or a higher one.
- A ledger event of an unknown type or with an unknown field is `schema`, not "newer": which types there are belongs to the format version.
- An unknown *algorithm* in a known version is `other_algorithm`: nobody can say more than that the record is consistent.

The identifiers `https://w3id.org/keraia/bundle/1.0` and `…/1.1` are used as names. They lead to this document once they are registered.

## 14. What no verifier can see

`conformance/damage.json` lists every kind of damage and forgery that a verifier has to notice, with the expected answer, and those that it cannot notice:

- **A history that somebody wrote anew from beginning to end.** Every hash can be computed by everybody. Such a bundle passes, with exit code 0. Report and answer say so in plain words. It is noticed by whoever kept an earlier digest or head, by `--input` if the checked file is another one, by `--online` if registries disagree, and by a person who knows what they signed.
- Answers of models and verdicts of auditors that were made up; times; names of persons; answers of registries, which sign nothing.
- A web page or a PDF that never looked like this. An own copy helps for the PDF.
- A true statement about a wrong source, a weak argument, a paper that is missing.

This is why a passed check never says that a document is true. It says that the record is whole, that everything a program can compute from it was computed again and agrees, and what the rest hangs on.

## 15. Conformance

`conformance/README.md` describes the files. Where a vector and this text disagree, the vector is right and the text has a defect. An implementation conforms if

1. it gives the results of all vectors for the algorithms it claims to have;
2. for each case of the corpus, done to a correct bundle of each profile named there, it answers with the expected exit code and has the expected finding among its findings;
3. it answers every correct bundle with 0, or with 2 if texts are left out or steps are not done, and says which.

## 16. Differences from the design

The design spec (section 11) had other files. What changed, and why:

- `prov.jsonld` is not in the bundle. It repeats the ledger in another language, is large, and can be made from the bundle at any time.
- `LICENSES/`, `entries.jsonl`, `release.json`, `plan.json`, `policy.json`, `config.json` and `prompts/` are gone. Every derived file is now made by the same rule from the ledger (4.1); texts of prompts are public blobs. A special form for each would be a rule more to write, to check and to get wrong.
- Stubs show type and document of what they hide. The design had only `seq`, `prev` and `hash`, with which everything before a stub could be exchanged.
- `ro-crate-metadata.json` describes and decides nothing.

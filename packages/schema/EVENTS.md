# Ledger events

The types in `src/events.ts` are the contract. This file says what the types cannot: when an event is written, how events refer to each other, and which choices were made where the design spec left a payload open. `test/samples.ts` has a valid payload for every type.

## Envelope

One event is one line of `events.jsonl`: the canonical JSON (JCS, RFC 8785) of

| Field | Part | Meaning |
|---|---|---|
| `v` | header | Always `1`. |
| `seq` | header | Position, from 0 without gaps. The only order that counts. |
| `prev` | header | `hash` of the previous event; for event 0 the SHA-256 of `keraia:ledger:v1`. |
| `type` | header | Type of the event. |
| `doc` | header | ID of the document the event belongs to, or `null`. See "Documents". |
| `id` | body | ULID of the event. |
| `ts` | body | UTC time with milliseconds. All events of one append share it. |
| `session` | body | The session the event belongs to. **Absent** (not `null`) for events of the project, such as `policy.recorded`. |
| `actor` | body | Who caused the event. |
| `command` | body | Optional. The command that wrote the event. See "Commands". |
| `data` | body | Payload. |
| `hash` | | SHA-256 of the header, see below. |

### Hash of an event

```
body = sha256(JCS({actor, command, data, id, session, ts}))   command and session only if the event has them
hash = sha256(JCS({v, seq, prev, type, doc, body}))
```

The header is public, the body can be hidden. A bundle that must not disclose an event replaces its line by a stub, which is the header with the hash of the body:

```
{"body": …, "doc": …, "hash": …, "prev": …, "redacted": true, "seq": …, "type": …, "v": 1}
```

- **A reader recomputes `hash` for every line, stubs included.** With a stub of only `seq`, `prev` and `hash` nobody could check that its `hash` covers its `prev`. Everything before the stub could then be replaced under an unchanged head.
- **A stub shows what kind of event it hides, and of which document**, and neither can be changed without changing the head. A report can therefore say "12 events of this document are hidden, 2 of them audits". The price: a bundle shows how many events of which types the project's other documents have.
- **A full line has no `body`; readers derive it.** A stored copy would add a check that is easy to forget: a reader that computes `hash` from the stored `body` and does not compare that with the content accepts any content. It would also cost about 80 bytes per line. Nothing is lost, since a stub is made by hashing the event once.
- `body` does not disclose the content, even if it can be guessed, because the ULID in it has 80 random bits. So no visible event may name the `id` of an event that can be hidden; references between events use `hash`.
- The three hashed inputs cannot be confused: a body starts with `{"actor"`, a header with `{"body"`, and `keraia:ledger:v1` is not JSON.
- `ledger.recovered` and `ledger.lock_recovered` cannot be redacted: behind a stub, a lost part of the ledger would go unnoticed.
- A consistent forgery of the whole chain is still a valid chain. It shows only against a head known from elsewhere.

### Documents

`doc` is 128 random bits in hex. It is public even if the document is confidential, so it is neither the slug, which may name the subject, nor a ULID, which tells when the work began.

- **The ledger assigns it when a slug appears for the first time.** That is normally `session.started`, long before `document.created`. The ID belongs to the slug: a later session on the same slug has the same `doc`, also if the first one never got a plan confirmed.
- An event with a `session` has the document of that session. The first event of a session must therefore name the document in `data.document`; `session.started` and `session.branched` do.
- An event without a session whose `data` has a `document` has the ID of that slug.
- Otherwise the caller says it: `doc` of an earlier event, or `null` for "no document". The ledger refuses an event for which neither is known. A forgotten document would otherwise hide, for example, an audit that was recorded without a session.
- `doc` is always `null` for events of the project (`project.initialized`, `config.recorded`, `policy.recorded`, `glossary.updated`, `bibliography.recorded`, `ledger.*`). It is never `null` for events that make no sense without a document (sessions except `session.ended`, input, plans, claims, audits, builds, releases, queue, escalations).

All of this is checked again on load.

### Commands

`command {key, fingerprint, index, count}` says that the event is number `index` of `count` events that one command of a client wrote. The caller of `append` passes `key` and `fingerprint` once for the batch.

- **A command counts once.** The ledger refuses a key it already has. `eventsOf(key)` returns what the command wrote, also after a restart, so the caller can repeat its answer.
- **A command is there as a whole or not at all.** If a power loss leaves only its first events, loading refuses with `torn`, as for an incomplete last line, even if every line is valid. `recover` removes these events and records their size and hash in `ledger.recovered`. This is safe: the append had not returned, so nobody was told that they exist, and the client's retry runs as if for the first time. If the head file shows that the command had been acknowledged, it is not an interrupted write but a loss, and recovery refuses with `truncated`.
- An incomplete command anywhere else is `corrupt`.
- **A batch without a command is not a transaction.** After a power loss its first events may be there without the rest. Only a batch whose every beginning is harmless may do without a command.
- **`fingerprint` is an HMAC, never a plain hash.** It covers the method, path and body of the request, and the body may be a short private message. A plain hash in an exported event would let anybody test guesses. The key is a secret of the project that stays in `.keraia/` and never enters the ledger or a bundle. If it is lost, repeated old commands are refused as different ones, which is the safe side.
- A bundle may redact any part of a command. The visible events must still fit: `index` and `count` have to leave room for the hidden ones.

### Blobs

A `BlobRef` is the hash of the stored bytes and a class. Blobs of the classes `chat`, `work` and `model_traffic` are stored as

```
16 random bytes, then the content                             sha256 = SHA-256 over both
```

Their hashes go into bundles without their content. The plain hash of "yes, delete it" or `ls -la` would tell the content to anybody who tries a list of likely texts. The salt stands inside the blob and not in the event, because events are exported: it becomes known exactly when the content does. Readers check the hash of the whole blob and skip 16 bytes.

- Equal private contents have different hashes. Do not compare them by hash, and expect no deduplication.
- **Never put the plain hash of private content into an event**, in no field. `before` in `workspace.written`, `workspace.observed` and `exec.completed` is therefore a `BlobRef`, too.
- Fetched bodies are never of a private class: their `FetchRecord` names the plain hash on purpose.

JCS sorts keys by UTF-16 code units. Numbers are integers up to 2^53−1; probabilities, scores and prices are decimal strings. In languages where `$` also matches before a final newline, patterns must be applied as full matches.

## General rules

1. **A payload does not repeat the envelope.** Who proposed a plan is the `actor` of `plan.recorded`; when a claim was made is its `ts`. Entities (`src/entities.ts`) have these fields, because entities are projections.
2. **Actor.** `model` for what a model role produced (`claim.asserted`, `plan.recorded`, `check.recorded` of class M). `human` for decisions, confirmations, edits and signatures. `tool` for a verifier that is a program (MiniCheck). `kernel` for everything else, including `model.requested`, `model.responded` and `tool.*`; the model's actual identity is in the payload of `model.responded`.
3. **IDs.** A field named after an entity (`claim`, `plan`, `trace`, `audit`, …) is the ULID the kernel gave that entity, not an event ID. Events are named by their `hash`: `human.decided.on` and `human.decided.replaces`.
4. **A claim version is `{claim, version}`.** The ULID and the `c:` handle stay the same across revisions.
5. **A missing follow-up means "still open".** A claim without its checks is pending, a `tool.called` without an end was interrupted. Events that must not be separated belong into one append with a `command`.
6. **Texts live in blobs.** Messages, model traffic, source text, shell output and work files are `BlobRef`s. Exceptions, because `verify` and the bundle need them: the plan, search queries, claim lines with anchors and quotes, probe statements, reasons given by a human.
7. **Blob labels.** `source_text` and `model_traffic` blobs name the sources whose text they contain (`model_traffic` may contain none). The export decides by this label, so a wrong one leaks text.

## Project and document

- `project.initialized` is always event 0. `kind: "check-bib"` marks the separate ledger of a bibliography check.
- `config.recorded.hash` and `policy.recorded.hash` are the SHA-256 of the JCS of the object next to them. The kernel writes them when a project is opened with settings that differ from the last recorded ones. They bind sessions started afterwards.
- `glossary.updated` applies to the whole project. The effective glossary is `policy.numbers.glossary` plus all additions minus all removals, in ledger order.
- **Plan.** `plan.recorded` holds one version of a plan. A human who edits a proposal records a new version (`actor: human`), and `plan.confirmed` then names it; confirmation itself never carries content. `auto: true` means `--auto-confirm-plan`.
- `document.created` follows the first confirmed plan. Until then the slug in `session.started` and `plan.recorded` is a reservation.
- `document.branch_selected.branch` is the ID of the session at the head of the branch.

## Sessions and branches

Every session has a parent position, and the history of a session is

```
history(S) = events of S, preceded by history(parent) up to and including the parent position
```

- A continuation starts with `session.started` whose `continues` names the previous session and the `seq` it continues from. If that session was the head of the active branch, the new one becomes the head.
- A branch starts with `session.branched` (`parent`, `from`) as the first event of the new session, followed by `session.started` without `continues`. It becomes active only by `document.branch_selected`.
- Events without `session` belong to every history once they are recorded.
- A handle counts as read before a claim if a `handle.issued` for its fragment is in the history of the claim's session at a lower `seq`.

`session.started.prompts` holds one public blob per role that uses a prompt. `tools.schemas` is the blob with the tool definitions; its hash is the hash of the tool set. `context.epoch_started` with `epoch: 0` and `reason: "session_started"` opens the first session and has no digest.

`session.ended.counts` says what the session recorded before this event: all its events, its `claim.asserted`, and its `check.recorded` by verdict. The ledger fills the counts in and checks them on load; the caller does not state them. A ledger without a closing event may have been cut, so `verify` reports its completeness as inconclusive. `check-bib` has no sessions: it ends with a `session.ended` without `session` and with `doc: null`, which counts all events without a session.

After a restart of the server, sessions that were running get `session.paused` with the reason `restart`.

## Input, models, tools

- `input.received.origin` tells a person's message (`user`) from service messages that the kernel or the host composed. `mode` is how it is delivered.
- `model.requested` and `model.responded` pair up by `(call, attempt)`. Every attempt is recorded, also failed ones. A check names its call in `method.call`.
- `model.responded` never guesses. `model` and `family` are `unknown` when the response does not name the model that answered, `usage` is absent when the provider reported none, and `familyDeclared` marks a family that only the configuration vouches for.
- `family` is `unknown` if it cannot be told from the response.
- A tool invocation is one `tool.called`, written before anything runs, and exactly one of `tool.completed`, `tool.failed`, `tool.denied`. Calls refused because the response was cut off (`truncated`) also get a `tool.called`.
- `content` is what the model saw, `output` the machine-readable result.

## Workspace

- `exec.started.before` and `exec.completed.after` are blobs with a `WorkManifest`. `changed` lists files whose hash differs between them.
- Work files are private, so events name them only by salted blobs. `before` is the blob that was recorded for the previous content. The plain hashes of the files are in the manifests, which are salted blobs themselves.
- D-ORIGIN compares an imported file with the hashes in all manifests, and with the content of the blobs in `workspace.written` and `workspace.observed`. `blob.sha256` is **not** the hash of the file.

## Sources

- **Source IDs.** `doi:` in lower case, `arxiv:` without a version, `openalex:`, `dblp:`, `acl:`, `s2:`, `file:sha256:`, and for web pages `url:<URL as recorded>`.
- **Resolving an `s:` handle.** Its target names a candidate (`id`). The source is the one registered with that ID in `source` or `aliases`, following `source.merged` from `from` to `into`. Whoever registers a source must therefore list the candidate's ID among the aliases. Without such a source the candidate has not been read.
- `source.registered` for a known ID replaces the earlier facts. If the canonical ID changes (a preprint gets published), register the new source and write `source.merged`.
- `Source.identity` and `Source.integrity` are not recorded here: they come from D-ID and D-RETRACT checks. The state is `retracted` or `withdrawn` by the reason of a failed check, `concern` or `correction` by a flag, `clean` for a pass without them, `unknown` otherwise.
- **`responses` and `fetch`.** A `FetchRecord` is what `net.fetch` returned. `outcome: "undetermined"` can only support `inconclusive`. A `not_found` behind a redirect is the answer of the last host, not of the first: check `redirects` before reading a 404 as "this DOI does not exist". Semantic Scholar and Brave responses are recorded without `body`.
- `search.performed.results` has an entry for every registry that answered. A registry in `registries` without one failed, and `responses` says why.
- **Snapshot.** `content.sha256` identifies the snapshot. `attempts` lists every step of the open access chain in order. A metadata-only read stores the registry record as the snapshot text (`origin: "registry:metadata"`), so it still has bytes, a hash and one fragment.
- **Extraction.** `text` is UTF-8 in NFC, `structure` the JCS of a `TextStructure`. An extractor returns both as one `ExtractionResult`; the port is `TextExtractor` in `@keraia/kernel/core`.
- **CSL.** `csl` is the response as received if it came from a registry. A record the kernel or the user composed is stored as JCS.
- **Fragments.** Offsets count Unicode code points of the extracted NFC text. The selectors (`exact`, `prefix`, `suffix`) of all fragments are one blob, a JCS array in the order of `fragments`: one blob per fragment would mean hundreds of synced files for every paper.
- **Handles.** Every handle, including `q:` and `c:`, has a `handle.issued` before its first use; other events never repeat it. The same handle may be issued again on another branch, always for the same target. `document` is absent only for candidates issued before a session has a document.

## Claims

- `claim.asserted` puts a claim in a place: `section`, `paragraph` and `ord` count from 0. **A section title is an authorial claim with `slot: "heading"`**, `paragraph: 0`, `ord: 0`. It gets the same linters, label and signature as other authorial text.
- Sections are ordered by the outline of the confirmed plan, then by first appearance.
- `claim.revised` replaces the content; the place stays. `postAudit` marks a revision after `request_revision`.
- `write_section` in `replace` mode retracts the old claims of the section (`section_replaced`) and asserts the new ones in the same append. A new claim that continues an old one names it in `supersedes`.
- `line` is the SHA-256 of the JCS array `[document, [fragment IDs, sorted]]`.
- `claim.parked` and `claim.escalated` last until the next `claim.revised`, `claim.retracted` or, for an escalation, `escalation.answered`.

## Checks

The class of a check is the first letter of its code. `pass` has no `reason`, `fail` and `inconclusive` always have one. A flag is never a verdict: D-RETRACT with an expression of concern is `pass` with `flags: ["concern"]`.

| Check | `fail` | `inconclusive` |
|---|---|---|
| D-HANDLE | `unknown_handle`, `wrong_handle_kind` | |
| D-READ-ORDER | `not_read_before` | |
| D-ANCHOR | `anchor_not_found`, `anchor_ambiguous`, `anchor_too_short`, `quote_mismatch` | `text_unavailable` |
| D-QUOTE-LEN | `quote_too_long`, `source_quota_exceeded` | |
| D-EVIDENCE-SECTION | `reference_list` | |
| D-NUM | `number_missing`, `unit_conflict` | |
| D-LINT-CITE | `citation_like`, `foreign_author` | |
| D-LINT-QUOTE | `quotation_mark`, `stray_apostrophe` | |
| D-GLYPH | `status_glyph`, `control_character` | |
| D-KIND | `malformed_line`, `wrong_markers`, `missing_anchor`, `missing_trace`, `web_trace`, `missing_premise`, `inactive_premise` | |
| D-MOVE | `move_not_allowed`, `attempts_exhausted` | |
| D-PREMISES | `premise_rejected` | `premise_unverified` |
| D-ID | `not_found`, `title_mismatch`, `year_mismatch`, `author_mismatch` | `no_independent_record`, `ambiguous_match`, `no_identifier` |
| D-SNAPSHOT-ID | `other_work` | `title_not_in_text` |
| D-RETRACT | `retracted`, `withdrawn` | `no_identifier` |
| D-WEB-ID | | `no_tls`, `redirects_missing` |
| D-ORIGIN | `agent_file` | |
| D-ACCESS | | `metadata_only`, `abstract_only` |
| D-VERSION | `newer_version`, `published_version` | |
| D-SECONDARY, D-SECTION | `secondary_citation`; `intro_or_related` | |
| D-NUM-AUTHORIAL | `digits_present` | |
| D-NUM-RUN | `number_in_run` (with `runs`), `number_not_in_run` | |
| D-SANDBOX, D-BUILD | `sandbox_inactive`; `output_differs` | D-BUILD: `text_unavailable` |
| M-SUPPORT-CHECK, M-SUPPORT-AUDIT | `not_supported`, `partially_supported`, `below_threshold` | `cannot_determine`, `between_thresholds`, `malformed_output`, `provider_refusal`, `provider_error`, `model_mismatch` |

Any check may be `inconclusive` with `offline`, `timeout`, `registry_unavailable`, `text_unavailable`, `extraction_failed`, `worker_unavailable`, `checker_error` or `plugin_error`. The schema accepts every reason for every check; this table is the agreement. New reasons, flags and obligations are appended in `src/vocabulary.ts`; then run `bun run generate:schema`.

`H-SIGN-RELEASE` is how reports show `release.signed` in a list of checks; it is not recorded as `check.recorded`.

`target` says what was checked: a claim version, a source (with the snapshot, if one was involved), a snapshot, a document (by the hash of its IR), a file offered for import, or an entry of a bibliography. `resolved` is the work that D-ID found.

## Document and release

- **The document hash is `ir.sha256`**, the hash of the JCS of the `DocumentIR`.
- `document.built.labels` has every claim version of the IR with its label and also the claims that were left out. `verify` recomputes them.
- `release` is created by the first `release.gated`; repeated runs of the gate keep it until the document changes.
- `release.signed` signs `ir` and `statement` together. The signer is the `actor`.
- `bundle.exported.head` is the last event inside the bundle.

## People

`human.decided` is a union by `decision`. The first six values are the decisions about claims of spec 6.8. `sign_plan`, `acknowledge` (an obligation of the release gate, such as a weak auditor) and `consent_online` (sending identifiers from the library to registries) were added because the spec asks for these records and names no event for them.

`replaces` is the `hash` of the earlier `human.decided` that this decision takes the place of. The ledger order decides anyway; `replaces` shows that the person knew of the earlier one.

`on` is the `hash` of the `claim.asserted` or `claim.revised` event the person looked at. An `override` lifts one source check for one claim version, and only while a repeated check gives the same `observed` result.

## Service

- `ledger.lock_recovered`: a stale lock was taken over: the process `pid` had died while it held the ledger. `pid: 0` means the lock file was unreadable. Every takeover is recorded at least once. If the next owner dies too before it could record the first takeover, a later one records both. If it dies right after recording, the same `pid` and `startedAt` appear twice and mean one death.
- `ledger.recovered`: an interrupted write of `removedBytes` was replaced by this event: an incomplete last line, an incomplete last command, or both.
- `ledger.recovered` with `lost`: **acknowledged events are gone.** The ledger once ended at `lost.head`, and events `lost.from` to `lost.head.seq` are missing; this event and later ones reuse their numbers. The `actor` is the person who accepted that. Whoever kept an old head finds it here. After a crash during the recovery itself there may be two such events with the same `lost.head`. A report shows every `lost`.
- `ledger.recovered` with `unprovenEnd`: **nothing proves that the ledger was complete at this point.** The head file, which names the last recorded event, was `missing` or `damaged`. All events before this one were verified as always; events after them may have existed. The `actor` is the person who accepted that. From this event on the end is protected again. A report shows every `unprovenEnd`, and `verify` cannot call such a ledger complete up to there.

## Added type: `bibliography.recorded`

The table of spec 6.5 has no event for `check-bib`, but its bundle must contain the parsed entries, and `verify` compares every derived file with the ledger. So the check records them: the hash of the file, the parser version, and a public blob with a JCS array of `{key, csl}` in file order. Checks refer to an entry as `{bibliography, entry}`, by position, since keys may repeat.

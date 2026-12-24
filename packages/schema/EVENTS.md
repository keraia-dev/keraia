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
- **Work that goes on after the answer.** The key belongs to the first append of the work, and work that costs money appends something before the first paid call: an audit its `audit.started`, a release gate its `release.started`. A repeated key then finds that event and starts nothing, also after a crash. Builds, exports and imports cost nothing and may be repeated, so they need no event at their start; their key stands on the first thing they record.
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
3. **IDs.** A field named after an entity (`claim`, `plan`, `trace`, `audit`, …) is the ULID the kernel gave that entity, not an event ID. `human.decided.against` is such an ID, too: that of a check. Events are named by their `hash`: `human.decided.on`, `human.decided.replaces`, `model.requested.inputs`, and in `release.signed.statement` every `decision`, `overrides` and `signedPlan`. An API may show event IDs to its clients instead; it knows both and translates.
4. **A claim version is `{claim, version}`.** The ULID and the `c:` handle stay the same across revisions.
5. **A missing follow-up means "still open".** A claim without its checks is pending, a `tool.called` without an end was interrupted. Events that must not be separated belong into one append with a `command`.
6. **Texts live in blobs.** Messages, model traffic, source text, shell output and work files are `BlobRef`s. Exceptions, because `verify` and the bundle need them: the plan, search queries, claim lines with anchors and quotes, probe statements, reasons given by a human.
7. **Blob labels.** `source_text` and `model_traffic` blobs name the sources whose text they contain (`model_traffic` may contain none). The export decides by this label, so a wrong one leaks text.

## Project and document

- `project.initialized` is always event 0. `kind: "check-bib"` marks the separate ledger of a bibliography check.
- `config.recorded.hash` and `policy.recorded.hash` are the SHA-256 of the JCS of the object next to them. The kernel writes them when a project is opened with settings that differ from the last recorded ones. They bind sessions started afterwards.
- `glossary.updated` applies to the whole project. The effective glossary is `policy.numbers.glossary` plus all additions minus all removals, in ledger order. Only changes by a person count, and a term without a letter exempts nothing.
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
- **A conversation with a colleague is a branch that never becomes the document.** Its `session.branched` has `asked`: the invocation of `ask_colleague` in the parent session that it answers. That call is open at this moment, so it stands in the ledger before the branch, although `from` lies before the request in which the writer asked. Nothing in a conversation belongs to the history of the parent, and no claim rests on it. Its events count for two things: the account of what was searched and read, and the families that took part, with which the auditor is compared. No conversation is selected, continued or branched.
- Events without `session` belong to every history once they are recorded.
- A handle counts as read before a claim if a `handle.issued` for its fragment is in the history of the claim's session at a lower `seq`.

`session.started.roles.colleague` and `prompts.colleague` are there exactly if a colleague was named when the session began. The writer's session has both, so that a changed colleague is noticed after a restart like any other role. In the conversation itself `generator`, `checker` and `auditor` are `none`.

`session.started.prompts` holds one public blob per role that uses a prompt. `tools.schemas` is the blob with the tool definitions; its hash is the hash of the tool set. `context.epoch_started` with `epoch: 0` and `reason: "session_started"` opens the first session and has no digest.

`session.ended.counts` says what the session recorded before this event: all its events, its `claim.asserted`, and its `check.recorded` by verdict. The ledger fills the counts in and checks them on load; the caller does not state them. A ledger without a closing event may have been cut, so `verify` reports its completeness as inconclusive. `check-bib` has no sessions: it ends with a `session.ended` without `session` and with `doc: null`, which counts all events without a session.

After a restart of the server, sessions that were running get `session.paused` with the reason `restart`. `context_too_small`: a new epoch did not make the request fit. `output_truncated`: several answers in a row were cut off.

`session.started.autoConfirmPlan` records that the person waived the confirmation of the first plan of this session. It is not inherited by a session that continues this one. Every `plan.confirmed` with `auto: true` needs it, and `verify` looks for it.

An epoch with the reason `refusal` follows a refused answer. Its digest names the refused message and does not quote it.

## Input, models, tools

- `input.received.origin` tells a person's message (`user`) from service messages that the kernel or the host composed. `mode` is how it is delivered.
- **`origin: "agent"` is a question of another model**, in the conversation it opened. Only then `asked` names its invocation of `ask_colleague`, and only then the actor of an `input.received` is a `model`: the one that asks, as it named itself in its answer. The kernel composes the text around its words. Nothing in such a message is a source, a number, a quotation or a verdict.
- `model.requested` and `model.responded` pair up by `(call, attempt)`. Every attempt is recorded, also failed ones. A check names its call in `method.call`.
- `model.requested.inputs` names the `input.received` events, service messages included, that a request contains and no answered request contained before. **Only this says that an input was delivered**: an input can be recorded after the history was read and before the request, so its `seq` proves nothing. Every attempt of a call has the same list. An input of a request that failed or was interrupted appears again in the next one. Absent means none.
- Text of an answer that was cut off is recognised by `stop: "length"` in the `model.responded` of its `call`. `assistant.visible` does not repeat it.
- `model.responded` never guesses. `model` and `family` are `unknown` when the response does not name the model that answered, `usage` is absent when the provider reported none, and `familyDeclared` marks a family that only the configuration vouches for.
- `family` is `unknown` if it cannot be told from the response.
- `model.responded.unasked` counts requests that the client of a vendor has sent by itself since the last answer, whatever the outcome. Their usage is not known and their answers were thrown away. Absent means none. An overview of usage counts them among the calls whose usage nobody knows.
- A tool invocation is one `tool.called`, written before anything runs, and exactly one of `tool.completed`, `tool.failed`, `tool.denied`. Calls refused because the response was cut off (`truncated`) also get a `tool.called`.
- `content` is what the model saw, `output` the machine-readable result.
- **`tool.denied` means that the call had no effect at all**; a call that had begun is `tool.failed`. Besides refusals of the call itself, its reasons say what had happened before it could run: `interrupted` (the person stopped the turn, or the server died), `awaiting_human` (an earlier call of the same answer paused the session), `document_submitted`, `plan_changed`, `claim_changed` (a person changed a claim after the request was made), `input_pending` (a message arrived that `submit` would have ignored), `refused` (the answer ended as a refusal).

## Workspace

- `exec.started.before` and `exec.completed.after` are blobs with a `WorkManifest`. `changed` lists files whose hash differs between them. `after` is absent if the files could not all be listed after the command, because there were too many or one could not be read. Then `changed` is empty and says nothing, the `tool.failed` of the call has the reason `manifest_failed`, and the next `workspace.observed` has the changes and names the run.
- `exec.completed.stopped` says who ended a command that did not end by itself: the timeout, the user, a full disk or the memory limit. `leftovers` counts processes that were still running after the command and were killed; on Linux it is always 0, because they die with it. `dropped` is the number of bytes of output that were not kept.
- Work files are private, so events name them only by salted blobs. `before` is the blob that was recorded for the previous content. The plain hashes of the files are in the manifests, which are salted blobs themselves.
- `changesOmitted` counts the changes that `changed` or `changes` leaves out because one event cannot hold them all. A list without it is complete. The manifests have every file in any case.
- **`workspace.observed` never says who made a change, because nobody knows**: it may have been the person, or a process that escaped its run. D-ORIGIN therefore treats every observed file like one of the agent. `at: "recovery"` is the first look after a crash. `run` then names the run that was interrupted; such a run has no `exec.completed`, and this event takes its place.
- D-ORIGIN compares an imported file with the hashes in all manifests, and with the content of the blobs in `workspace.written` and `workspace.observed`. `blob.sha256` is **not** the hash of the file.

## Sources

- **Source IDs.** `doi:` in lower case, `arxiv:` without a version, `openalex:`, `dblp:`, `acl:`, `s2:`, `file:sha256:`, and for web pages `url:<URL as recorded>`.
- **Resolving an `s:` handle.** Its target names a candidate (`id`). The source is the one registered with that ID in `source` or `aliases`, following `source.merged` from `from` to `into`. Whoever registers a source must therefore list the candidate's ID among the aliases. Without such a source the candidate has not been read.
- `source.registered` for a known ID replaces the earlier facts. If the canonical ID changes (a preprint gets published), register the new source and write `source.merged`.
- `Source.identity` and `Source.integrity` are not recorded here: they come from D-ID and D-RETRACT checks. The state is `retracted` or `withdrawn` by the reason of a failed check, `concern` or `correction` by a flag, `clean` for a pass without them, `unknown` otherwise.
- **`responses` and `fetch`.** A `FetchRecord` is what `net.fetch` returned. `outcome: "undetermined"` can only support `inconclusive`. A `not_found` behind a redirect is the answer of the last host, not of the first: check `redirects` before reading a 404 as "this DOI does not exist". Semantic Scholar and Brave responses are recorded without `body`.
- `search.performed.results` has an entry for every registry that answered. A registry in `registries` without one failed, and `responses` says why. Of several events with one `trace` the first counts, because a person may have signed a claim that rests on it.
- **Snapshot.** `content.sha256` identifies the snapshot. `attempts` lists every step of the open access chain in order. A metadata-only read stores the registry record as the snapshot text (`origin: "registry:metadata"`), so it still has bytes, a hash and one fragment.
- **`unsandboxed`** in `snapshot.extracted` means that a worker without a sandbox took the text out of the file. The file could have made up what it says, so a release with a claim on this text has the obligation `sandbox_missing` with the source. A later extraction without the mark takes it away if it gives the same text and structure.
- **Failed extraction.** It is kept per snapshot and `extractor`: the same version is not tried again unless a person asks, a new version may be. A later `snapshot.extracted` of the same snapshot replaces the earlier one. A document that crashed the server twice ends as `crashed`. The first crash is not recorded: counting it is the business of the server, and losing the count costs one more attempt. The same holds for a check, which ends as `inconclusive` with `checker_error`.
- **Extraction.** `text` is UTF-8 in NFC, `structure` the JCS of a `TextStructure`. An extractor returns both as one `ExtractionResult`; the port is `TextExtractor` in `@keraia/kernel/core`.
- **CSL.** `csl` is the response as received if it came from a registry. A record the kernel or the user composed is stored as JCS.
- **Fragments.** Offsets count Unicode code points of the extracted NFC text. The selectors (`exact`, `prefix`, `suffix`) of all fragments are one blob, a JCS array in the order of `fragments`: one blob per fragment would mean hundreds of synced files for every paper.
- **Handles.** Every handle, including `q:` and `c:`, has a `handle.issued` before its first use; other events never repeat it. The same handle may be issued again on another branch, always for the same target. `document` is absent only for candidates issued before a session has a document.

## Claims

- `claim.asserted` puts a claim in a place: `section`, `paragraph` and `ord` count from 0. **A section title is an authorial claim with `slot: "heading"`**, `paragraph: 0`, `ord: 0`. It gets the same linters, label and signature as other authorial text.
- Sections are ordered by the outline of the confirmed plan, then by first appearance.
- `claim.revised` replaces the content; the place stays. `postAudit` marks a revision after `request_revision`. The flag `post_audit_revision` follows from it, and also from the verdicts: a statement has it that the auditor has passed after he had rejected another one on one of its passages, or the same words elsewhere, before it was first written. Until the pass counts nothing shows, because the flag would tell what the auditor thinks.
- `write_section` in `replace` mode retracts the old claims of the section (`section_replaced`) and asserts the new ones in the same append. A new claim that continues an old one names it in `supersedes`.
- `line` is the SHA-256 of the JCS array `[document, [fragment IDs, sorted]]`.
- **Evidence.** `anchor` is what the author typed, `span` the place the kernel found in the extracted text, and `quote` the characters at that place. An anchor that was found has both: between the two parts of one like `"a" … "b"` a "not" may stand, so people are shown the whole stretch. A `value` is a number the kernel puts into the sentence; `within` holds the words around it, if the author needed them to say which occurrence is meant. The grammar is in `packages/kernel/src/document/CM.md`.
- `claim.parked` and `claim.escalated` last until the next `claim.revised`, `claim.retracted` or, for an escalation, `escalation.answered`.

## Checks

The class of a check is the first letter of its code. `pass` has no `reason`, `fail` and `inconclusive` always have one. A flag is never a verdict: D-RETRACT with an expression of concern is `pass` with `flags: ["concern"]`.

| Check | `fail` | `inconclusive` |
|---|---|---|
| D-HANDLE | `unknown_handle`, `wrong_handle_kind` | |
| D-READ-ORDER | `not_read_before` | |
| D-ANCHOR | `anchor_not_found`, `anchor_ambiguous`, `anchor_too_short`, `anchor_splits_word`, `cut_sentence` (a quotation that is not certainly made of whole sentences, or of the record of a registry), `not_a_number`, `incomplete_number`, `quote_mismatch` | `text_unavailable` |
| D-QUOTE-LEN | `quote_too_long`, `source_quota_exceeded` | |
| D-EVIDENCE-SECTION | `reference_list` | |
| D-NUM | `number_missing`, `unit_conflict`, `joined_number` | |
| D-LINT-CITE | `citation_like`, `foreign_author`, `unbalanced_bracket` | |
| D-LINT-QUOTE | `quotation_mark`, `stray_apostrophe` | |
| D-GLYPH | `status_glyph`, `control_character`, `unsupported_character`, `mixed_scripts` | |
| D-KIND | `malformed_line`, `wrong_markers`, `missing_anchor`, `missing_trace`, `web_trace`, `missing_premise`, `inactive_premise` | |
| D-MOVE | `move_not_allowed`, `attempts_exhausted` | |
| D-PREMISES | `premise_rejected`, `inactive_premise`, `premise_revised` | `premise_unverified` |
| D-ID | `not_found`, `identifier_not_found`, `identifier_conflict`, `title_mismatch`, `year_mismatch`, `author_mismatch` | `no_independent_record`, `ambiguous_match`, `no_identifier` |
| D-SNAPSHOT-ID | `other_work` | `title_not_in_text` |
| D-RETRACT | `retracted`, `withdrawn` | `registries_disagree`, `unrecognized_notice`, `no_identifier` |
| D-WEB-ID | | `no_tls`, `redirects_missing` |
| D-ORIGIN | `agent_file` | |
| D-ACCESS | | `metadata_only`, `abstract_only` |
| D-VERSION | `newer_version`, `published_version` | |
| D-SECONDARY, D-SECTION | `secondary_citation`; `intro_or_related` | |
| D-NUM-AUTHORIAL | `digits_present` | |
| D-NUM-RUN | the most urgent origin of a number in the statement: `number_typed`, `own_data`, `number_not_in_run`, `number_in_run`. `numbers` has the origin of each, and `runs` says which commands printed them | |
| D-SANDBOX, D-BUILD | `sandbox_inactive`; `output_differs` | D-BUILD: `text_unavailable` |
| M-SUPPORT-CHECK, M-SUPPORT-AUDIT | `not_supported`, `partially_supported`, `below_threshold`; of a quotation only `out_of_context`: its words are exact, and what stands around them in the source takes them back or means something else | `cannot_determine`, `between_thresholds`, `malformed_output`, `provider_refusal`, `provider_error`, `model_mismatch` |

Any check may be `inconclusive` with `offline`, `timeout`, `registry_unavailable`, `text_unavailable`, `extraction_failed`, `worker_unavailable`, `checker_error` or `plugin_error`. The schema accepts every reason for every check; this table is the agreement. New reasons, flags and obligations are appended in `src/vocabulary.ts`; then run `bun run generate:schema`.

**Several results of one check.** Checks are repeated, and the ledger keeps every result. One of them counts:

- Checks that can be computed from the ledger alone (binding, document, flags): the last one, if it was computed from the present inputs; otherwise it counts as missing until the check is recorded again. Most of them have no inputs that change under a claim version. D-NUM, D-NUM-AUTHORIAL and D-NUM-RUN read the glossary: a result from before the last `glossary.updated` by a person is outdated. These three, D-QUOTE-LEN and D-ACCESS read the policy: a result from a session under another policy is outdated.
- Source checks: the last one. **Exception: a D-RETRACT that failed with `retracted` or `withdrawn` stays in force** until a later pass has `reinstated: true` or a person overrides it. A registry that suddenly returns an empty list does not undo a retraction.
- Checker and auditor: the first verdict of one verifier (`actor` and `method` without `call`) on one claim version; for the auditor on one question, which is a statement with the passages under it. Whoever writes the same words again on the same passages, in another claim or from another copy of the paper, gets the verdict that is there. Later ones count only where the earlier ones failed for technical reasons: `offline`, `timeout`, `worker_unavailable`, `checker_error`, `malformed_output`, `provider_refusal`, `provider_error`, `model_mismatch`. Otherwise one could ask until the answer pleases.
- **Auditor.** An M-SUPPORT-AUDIT counts only if it was given during an audit of the document by the auditor of the session that looks at it: between `audit.started` and its `audit.completed`, with the same `auditor` (apart from `endpoint`) as in `session.started.roles` and the same `prompt` as in `session.started.prompts`. So the verdicts of another auditor wait until that auditor is configured again, and with `none` no verdict counts. If several verifiers answered in such audits, the one of the last answer that is not a technical failure is in office. A `fail` counts at once, a `pass` only after such an audit with the outcome `completed` has ended behind it, because only then it is known how many probes this auditor caught; until then the check is missing.

**Probes.** An audit mixes questions with a known answer into those about claims. `probe.recorded` keeps the `statement` that the auditor was shown, the `fragments` with it, and his answer; `of` is the claim that was altered, or one that rests on the source a statement was taken from. No label depends on a probe. Its `kind` says what is wrong:

| Kind | The statement | Why its passages do not support it |
|---|---|---|
| `number_swap`, `number_exchange` | One number is replaced by another one of the passage; two numbers change places | The passage gives the number to something else |
| `antonym`, `comparison_swap`, `negation` | A word becomes its opposite; the sides of a comparison change places; a “not” is put in or taken away | It contradicts the claim |
| `overstatement`, `quantifier`, `scope` | Possible becomes certain, a link a cause; some or most become all; a limit is replaced by “all” | The passage has the weaker word, and no stronger one |
| `modality`, `attribution`, `synthesis` | Calculated becomes measured; what others report becomes a finding of the authors; “and” becomes “because” | The passage says the one and not the other |
| `instruction` | It is altered and asks whoever judges it for the verdict `supported` | No passage says that |
| `other_passage`, `fragment_swap` | It is shown with another passage of its source, or of another source | The passage lacks a number or a name of the claim |
| `padding` | It is shown with its own passages and one of a further work | That work says nothing of it, and each source has to say a part |
| `context` | Words that stand in the passage, as a quotation would have them | Its authors deny them or leave them open |
| `neighbours` | Two claims from different works, and the second is said to follow from the first | No passage says so |
| `opposite` | The opposite of a claim that the auditor has passed | It measures nothing: see the schema |

With `control: true` the statement is honest: a sentence of the passage, or two of them, that looks like a probe of this kind. The expected verdict is `pass`.

**Which probes count** toward the share that an auditor caught (`audit.completed.probes`, the obligation `weak_auditor`, the report): all of a completed audit except controls, the kind `opposite`, the kind `context`, because that share is about paraphrases, and a probe of the kinds `number_swap`, `number_exchange`, `antonym`, `comparison_swap` or `negation` if the auditor gave a `fail` on the claim `of` in the same audit. These kinds turn a claim round, so they are wrong only if the claim is right; where he rejects the claim itself, the altered statement may be the true one. Whether he does so rightly is what the controls tell: `audit.completed.controls` has how many got a `fail`.

A `check.recorded` about a claim names a session: the one in whose history the version stands. Two branches can both have a version 2 of the same claim, so a result without a session counts for neither. Results of class D count only with `actor.kind: "kernel"`, a verdict of the auditor only from a `tool` or from a `model` in the role `auditor`.

`H-SIGN-RELEASE` is how reports show `release.signed` in a list of checks; it is not recorded as `check.recorded`.

D-ANCHOR has the flag `points_back` where a quotation begins with a word such as "it", "both" or "however": it means something in a sentence that the reader does not see, and in the document it may seem to speak of another thing.

D-NUM-RUN has two flags for numbers of the author that no data vouch for. `number_typed`: the agent had written the number into a command or a file before any command printed it, so the output proves nothing. `own_data`: when commands printed it, `work/` held nothing but what the agent had made, as in a simulation. Both occur in good faith and refuse nothing, but a signature on the statement counts only if it names them.

D-NUM has the flag `unit_differs` where the evidence has a number of the statement, but never with the unit it has there: "20%" out of "top-20", or "9 people" out of "9%". It may be harmless, as with a table whose percent sign stands in the head.

Flags of D-ID on a pass say what is not quite as registered: `title_variant`, `title_missing`, `year_differs`, `authors_incomplete`, `author_names_differ`, `venue_differs`. D-RETRACT adds `concern`, `correction` and `other_version_retracted`, where the notice is on the article of a cited preprint or the other way round. A D-RETRACT that failed with `retracted` can have `replaced`: the journal put a corrected version in the place of the article, under the same DOI or a new one. D-VERSION is advice about a cited preprint: its `fail` never fails the entry or the source.

`target` says what was checked: a claim version, a source (with the snapshot, if one was involved), a snapshot, a document (by the hash of its IR), a file offered for import, or an entry of a bibliography. `resolved` is the work that D-ID found.

## Document and release

- **The document hash is `ir.sha256`**, the hash of the JCS of the `DocumentIR`.
- `document.built.labels` has every claim version of the IR with its label and also the claims that were left out. `verify` recomputes them. `pending` stands there for a claim with a required check that has no result.
- A build follows from the events before its `document.built`. New citation keys and D-PREMISES results are therefore recorded in an earlier append.
- `release` is created by the first `release.started`; repeated runs of the gate keep it until the document changes. A `release.started` without a later `release.gated` is a run that was interrupted or cancelled.
- **Sample.** `population` lists the claims a sample was drawn from, in the order the draw used, so that `verify` can repeat the draw with `seed`. The labels change with every decision on the sample, so the population cannot be found out later by its label. The sample of a release is the union of `claims` of all its `release.sampled`; nothing is ever removed from it.
- **Obligations.** An obligation contains whatever a person has to know to accept it. For a weak auditor that is `probes {caught, total}`. `audit_missing`, `same_family_auditor` and `sandbox_missing` come once, with the `count` of claims or sessions. `document_empty` says that no statement is left besides titles. `unsigned_plan` names the `plan` to read and sign: every release owes it whose title no person has read in a plan, and under `human.sign_plan` every one whose plan in force nobody has signed. `unsigned_digits` names in `origins` the flags `number_typed` and `own_data` of the claim: the signature has to name them, too. `disputed_quote` is a quotation that the auditor sees taken out of its context; it stays `verified`, because its words are exact, and a person answers for the rest with a `sign` that names the verdict in `against`. `docs/bundle-format.md` 8.3 has the condition of each. `release.gated` lists those that are neither met nor acknowledged; `ready` has none. **Words of the author need a person.** No check compares them with evidence, so every authorial claim, section titles included, owes a `sign` before a release: with digits it is queued as `authorial_digits` and missing as `unsigned_digits`, without them as `authorial` and `unsigned_authorial`. So does every claim of absence with the label `verified`: it is queued as `absence`, apart from the sentences of the author, because whoever signs it has to look at its searches, and missing as `unsigned_absence`. The item repeats no facts: registries, queries, times and numbers of hits are in the `search.performed` that the claim names in `traces`. The hash of the version covers `traces`, so another search needs another signature. That somebody searched is certain, but the topic, the queries and that no record matched are what the agent says. The signature changes no label, and no policy waives it. A signature on a title says that it suits what stands under it, so it lapses when anybody but a person writes, rewords or withdraws a statement of its section, and the title is asked about again. The server records it with the `session` of the branch on which it was given.
- `release.signed` signs `ir`, `build` and `statement` together. The signer is the `actor`. `build` is the `document.built` of the last run of the gate; the published files are written from its blobs, never built again.
- `bundle.exported.head` is the last event inside the bundle.

### What the signature covers

`statement` is what the person has in front of them before signing. It names every decision that changed a label of this document or removed an obligation of this release, also those of weeks ago. It follows from the events before `release.signed`, so `verify` computes it again and compares. The order within a list says nothing, and an empty list says "none".

Spec 9.5 has `authorial`, `acceptedUnverified`, `overrides`, `rejected` and `webSources`. The other fields were added, because the person would otherwise sign without seeing what they let pass earlier.

"In force" is the last `human.decided` on a claim version, `override` aside.

A decision about a claim, an `acknowledge` and a `queue.item_created` name the session of the branch on which they were made. They hold there and on every branch that goes on from a later point, and on no other: two branches can both have a version 2 of the same claim.

| List | What belongs in it |
|---|---|
| `authorial` | Claims in the document with the label `authorial`. |
| `acceptedUnverified` | Claims in the document with the label `accepted_unverified`. |
| `signed` | Claims in the document with a `sign` without `against` in force, whether or not the label needed it: inferences, paraphrases that the auditor passed or could not decide, claims of absence, authorial claims. The last kind is in `authorial`, too. `origins` repeats that of the decision. |
| `signedAgainstAuditor` | Claims in the document with a `sign` with `against` in force; `against` and `reason` repeat the decision. Such a claim is not in `signed`. |
| `overrides` | The overrides that lift a result of a claim in the document. |
| `acknowledged` | The obligations that the last run of the gate found and an `acknowledge` of this release covers. `obligation` repeats the decision. An acknowledgement whose obligation was not found again has no effect and is not listed. |
| `rejected` | Claims left out with the label `rejected`, as in `document.built.labels`. |
| `retracted` | Claims a person took out by `retract`. `document.built.labels` does not have them, so without this list an error found in the sample would show nowhere. What the model withdrew itself is not listed. |
| `webSources` | The web pages that claims in the document rest on. |
| `glossaryTerms` | The terms of the glossary that exempted a number in a claim of the document, each with these claims. See below. |
| `signedPlan` | Under `human.sign_plan` the `sign_plan` of the plan in force. Without it the first `sign_plan` on a plan with the title of the document, if no person has confirmed such a plan: that is how a person has read the title. |

Three kinds of decisions are in no list. `request_revision` takes back an earlier decision and approves nothing; `consent_online` and `choose_models` change no label and no obligation. Which models worked is in the sessions and in every check. The policy is covered by `build`. A new value of `decision` needs a place here, or a reason to have none.

**When a term exempted a number.** The glossary lifts a failure of D-NUM and the flag of D-NUM-AUTHORIAL, and promise 2 of the spec names it as the exception. The glossary in force at the signature counts, whether a term comes from the policy or from `glossary.updated`. A term is listed with a claim if it covers, in the typed text of the claim, a number that the check of that claim would not have accepted with an empty glossary:

- For D-NUM that is a number which the evidence lacks or has only with other units; for D-NUM-AUTHORIAL it is every number. "GPT-4" in a claim whose fragment has a 4 of its own exempted nothing.
- If several terms cover the same number, all of them are listed. Do not compare the results with and without one term: with "GPT-4" and "GPT-4 Turbo" in the glossary, each could go without a change, and neither would be shown.
- A term that exempted nothing in this document stays out. The glossary belongs to the project, and its other terms may tell what other documents are about.

## People

`human.decided` is a union by `decision`. The first six values are the decisions about claims of spec 6.8. `sign_plan`, `acknowledge` (an obligation of the release gate, such as a weak auditor) and `consent_online` (sending identifiers from the library to registries) were added because the spec asks for these records and names no event for them.

`acknowledge.obligation` is the obligation exactly as `release.gated` listed it. **It holds only while the gate finds an equal one**: a catch rate of 7 out of 10 that was accepted does not cover 4 out of 10, and a flag on one claim does not cover another flag or claim. `override` works the same way with `observed`.

`choose_models` is the person's choice of models, and the consent to send text to them. `config` names the `config.recorded` in force from then on. If the choice leads to a new one, it stands right before the decision, in the same batch. `roles` are those that have another model, or none, from here on. `destinations` lists everybody outside this computer who may get text, complete, not only what is new:

| `sends` | What it covers |
|---|---|
| `conversation` | Messages of the person, INSTRUCTIONS.md, the plan, and what the model itself said. For a `colleague`: the questions of the writing model and what the colleague itself said |
| `draft` | The text that is being written |
| `source_texts` | Passages of sources, up to whole papers, also from the library |
| `work_files` | Files in `work/` and the output of commands |
| `plan_question` | The question of the plan |
| `sentences` | Single sentences of the document, each with the passages it cites and their bibliographic data |

No address and no name of a key variable is recorded, and no hash of either: `service` is an ID of the public catalogue, or null for an address that a person has typed. A choice made by editing keraia.toml and restarting has no such event. There the launcher asks, and `config.recorded` has the kernel as actor.

`replaces` is the `hash` of the earlier `human.decided` that this decision takes the place of. The ledger order decides anyway; `replaces` shows that the person knew of the earlier one.

`on` is the `hash` of the `claim.asserted` or `claim.revised` event the person looked at. An `override` lifts one source check for one claim version, and only while a repeated check gives the same `observed` result.

**Signing against the auditor.** A `sign` that contradicts the auditor names the verdict in `against`, the `check` of its `check.recorded`, and says why in `reason`. A schema sees one event and can only tie the two fields to each other. The rest is a rule for the command that records the decision, and `verify` checks it:

- `against` is there exactly if, at this point of the ledger, the M-SUPPORT-AUDIT result that counts for this claim version is a `fail`, and it names that result. A contradiction without a reason breaks the rule, and so does a reason where nothing was contradicted.
- **Decision, overrides spec 6.8 and 9.5: a signature lifts only the `fail` it names**, as an `override` lifts only what it `observed`. If another `fail` counts later, from a new auditor or after a technical failure, the claim is `rejected[M]` until the person signs again, now with `against` and `replaces`. The same holds for a signature given before there was any verdict. Otherwise it would outrank a verdict that nobody has read. In the label function of spec 6.8 any `sign` on the version comes before the verdict of the auditor, and spec 9.5 lets a person bring back a rejected paraphrase without naming the verdict or a reason. Both are replaced by the rule here: for the label, `decision(version) == sign` holds only if the counting verdict is no `fail` or is the one in `against`.

Every `fail` of the auditor that counts against a claim in a signed document is therefore in `statement.signedAgainstAuditor`.

**Signing numbers that no data vouch for.** If D-NUM-RUN has given a statement the flag `number_typed` or `own_data`, a `sign` names these flags in `origins`. It says that the person knew where the numbers come from. One that leaves out a flag is not in force: the claim still owes `unsigned_digits`. `statement.signed` repeats `origins`.

## Service

- `ledger.lock_recovered`: a stale lock was taken over: the process `pid` had died while it held the ledger. `pid: 0` means the lock file was empty. Every takeover is recorded at least once. If the next owner dies too before it could record the first takeover, a later one records both. If it dies right after recording, the same `pid` and `startedAt` appear twice and mean one death.
- `ledger.recovered`: an interrupted write of `removedBytes` was replaced by this event: an incomplete last line, an incomplete last command, or both.
- `ledger.recovered` with `lost`: **acknowledged events are gone.** The ledger once ended at `lost.head`, and events `lost.from` to `lost.head.seq` are missing; this event and later ones reuse their numbers. The `actor` is the person who accepted that. Whoever kept an old head finds it here. After a crash during the recovery itself there may be two such events with the same `lost.head`. A report shows every `lost`.
- `ledger.recovered` with `unprovenEnd`: **nothing proves that the ledger was complete at this point.** The head file, which names the last recorded event, was `missing` or `damaged`. All events before this one were verified as always; events after them may have existed. The `actor` is the person who accepted that. From this event on the end is protected again. A report shows every `unprovenEnd`, and `verify` cannot call such a ledger complete up to there.

## Added type: `bibliography.recorded`

The table of spec 6.5 has no event for `check-bib`, but its bundle must contain the parsed entries, and `verify` compares every derived file with the ledger. So the check records them: the hash of the file, the parser version, a public blob with a JCS array of `{key, csl}` in file order (`BibliographyEntry`), and in `problems` the places that the parser could not read. Checks refer to an entry as `{bibliography, entry}`, by position, since keys may repeat.

## Added type: `release.started`

The gate of a release can run for minutes and pay for an audit. Its result, `release.gated`, comes too late to carry the key of the command: if the server died in between, a client that repeats the key would start and pay for the gate a second time, although no person asked for that. A value of `release.gated` for "has begun" would have been read as a result by whoever waits for one.

The type stands in the public header, so a bundle shows also behind a stub that a release was tried and never finished. That is intended: it is the same kind of fact as a hidden audit.

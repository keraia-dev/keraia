# Ledger events

The types in `src/events.ts` are the contract. This file says what the types cannot: when an event is written, how events refer to each other, and which choices were made where the design spec left a payload open. `test/samples.ts` has a valid payload for every type.

## Envelope

One event is one line of `events.jsonl`: the canonical JSON (JCS, RFC 8785) of

| Field | Meaning |
|---|---|
| `v` | Always `1`. |
| `seq` | Position, from 0 without gaps. The only order that counts. |
| `id` | ULID of the event. |
| `ts` | UTC time with milliseconds. All events of one append share it. |
| `type`, `data` | Type and payload. |
| `session` | The session the event belongs to. **Absent** (not `null`) for events of the project, such as `policy.recorded`. |
| `actor` | Who caused the event. |
| `prev` | `hash` of the previous event; for event 0 the SHA-256 of `keraia:ledger:v1`. |
| `hash` | SHA-256 of the JCS of the event without `hash`. |

JCS sorts keys by UTF-16 code units. Numbers are integers up to 2^53−1; probabilities, scores and prices are decimal strings. In languages where `$` also matches before a final newline, patterns must be applied as full matches.

## General rules

1. **A payload does not repeat the envelope.** Who proposed a plan is the `actor` of `plan.recorded`; when a claim was made is its `ts`. Entities (`src/entities.ts`) have these fields, because entities are projections.
2. **Actor.** `model` for what a model role produced (`claim.asserted`, `plan.recorded`, `check.recorded` of class M). `human` for decisions, confirmations, edits and signatures. `tool` for a verifier that is a program (MiniCheck). `kernel` for everything else, including `model.requested`, `model.responded` and `tool.*`; the model's actual identity is in the payload of `model.responded`.
3. **IDs.** A field named after an entity (`claim`, `plan`, `trace`, `audit`, …) is the ULID the kernel gave that entity, not an event ID. The one exception is `human.decided.on`, the `hash` of an event.
4. **A claim version is `{claim, version}`.** The ULID and the `c:` handle stay the same across revisions.
5. **An append is one write, not a transaction.** After a power loss only its first events may be there. A missing follow-up means "still open": a claim without its checks is pending, a `tool.called` without an end was interrupted.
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

## Input, models, tools

- `input.received.origin` tells a person's message (`user`) from service messages that the kernel or the host composed. `mode` is how it is delivered.
- `model.requested` and `model.responded` pair up by `(call, attempt)`. Every attempt is recorded, also failed ones. A check names its call in `method.call`.
- `family` is `unknown` if it cannot be told from the response.
- A tool invocation is one `tool.called`, written before anything runs, and exactly one of `tool.completed`, `tool.failed`, `tool.denied`. Calls refused because the response was cut off (`truncated`) also get a `tool.called`.
- `content` is what the model saw, `output` the machine-readable result.

## Workspace

- `exec.started.before` and `exec.completed.after` are blobs with a `WorkManifest`. `changed` lists files whose hash differs between them.
- The hash of a file after `workspace.written` is `blob.sha256`; there is no separate field.
- D-ORIGIN compares an imported file with every hash in `workspace.written`, `workspace.observed` and the manifests of `exec.completed`.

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

`on` is the `hash` of the `claim.asserted` or `claim.revised` event the person looked at. An `override` lifts one source check for one claim version, and only while a repeated check gives the same `observed` result.

## Service

- `ledger.lock_recovered`: a stale lock was taken over. `pid: 0` means its file was unreadable.
- `ledger.recovered`: an incomplete last line of `removedBytes` was replaced by this event.

## Added type: `bibliography.recorded`

The table of spec 6.5 has no event for `check-bib`, but its bundle must contain the parsed entries, and `verify` compares every derived file with the ledger. So the check records them: the hash of the file, the parser version, and a public blob with a JCS array of `{key, csl}` in file order. Checks refer to an entry as `{bibliography, entry}`, by position, since keys may repeat.

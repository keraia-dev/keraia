# Building the terminal client

For whoever writes the terminal interface of Keraia. You need this file, [openapi.yaml](openapi.yaml) and [events.md](events.md). You do not need the server: [examples/](examples/README.md) has a recorded session to replay. The [README](README.md) explains the reasons; sections are referred to as "README 6.3".

The reader of your screens is one researcher at one keyboard. The product makes one promise: whatever is shown as verified was verified by the kernel. The interface is outside the trusted part, so the kernel cannot stop a client from drawing a green tick next to a lie. This guide is about not doing that.

## 1. Rules that come before design

1. **Never compute a label, a basis, a counter of obligations or a permission.** Draw `label` and `by` as received. Offer exactly the `allowedActions` you were given.
2. **Never draw `WorkText` like document text.** It has its own colour and the words "agent notes · unverified" on the block. Not only a colour: terminals without colours exist.
3. **Status marks only from kernel segments.** Colours and glyphs for a status are drawn for `RenderSegment` with style `kernel_mark` or `status`, and for the fields `label` and `by`. Never because a text contains a tick.
4. **Clean every string before printing**, also those the server has cleaned (section 4).
5. **An approval needs its own key press**, for one thing that is completely visible. Never repeat an approval with a new `basis` by yourself.
6. **`unknown` is not `clean`, `pending` is not `verified`, `inconclusive` is not `fail`, a missing count is not zero.** Each has its own word on the screen.
7. **Unknown values are the weakest value.** An unknown label is drawn as unverified, an unknown kind of entry as a plain line.
8. **Nothing the auditor said goes to the agent.** Do not offer "quote in message" on answers marked `x-keraia-exposes`, and do not prefill messages from them.
9. **No secrets, no telemetry, no other network.** The client talks to the socket and to nothing else. It opens a web address only when the person asks.
10. **Read limits from `getCapabilities`**, never from the documentation.

## 2. Starting

1. Find the project: the nearest folder upwards that has `keraia.toml`. Resolve it to its canonical path.
2. Run `keraia serve --detach` in it and read one line of JSON (README 3). On `ok: false` show the message and the offer for that code, and stop.
3. Read `.keraia/run/server.json`. Take the `unix` endpoint. Check that the folder of the socket belongs to you and has mode 0700.
4. `getHealth`. While `status.state` is `starting`, show `progress` and ask again every 250 ms. Compare `project.root` with your own path; if it differs, stop. Compare `api.major`.
5. `getCapabilities`. Hide every feature whose operation is not in `operations`.
6. `getProject`. Draw the frame of the screen.
7. `streamEvents` with the cursor of the project.
8. Open the document and session that were used last, or the empty session screen.

Send `X-Keraia-Client: <name>/<version>` with every request.

## 3. States

### 3.1. Connection

```text
            launcher ok              health ready             hello + caught_up
 launching ─────────────▶ checking ─────────────▶ loading ─────────────▶ live
     │                        ▲                      ▲                  │   │
     │ ok:false               │ launcher ok          │ history_diverged │   │ status read_only
     ▼                        │                      │ cursor_ahead     │   ▼
  failed ◀── gives up ─── relaunching ◀── refused ── offline ◀─ end ────┘  read-only
                                                     │   ▲      or 45 s silence
                                                     └───┘ random wait, 0…250 ms, doubling to 10 s
```

| State | Screen | Commands |
|---|---|---|
| `launching`, `checking` | Progress of the ledger check | none |
| `loading` | Frame with placeholders | none |
| `live` | Everything | all |
| `offline` | Last known content with "offline since 12:41" | blocked, drafts are kept |
| `read-only` | Everything, with the reason from `status` | blocked |
| `failed` | Message of the launcher and what can be done | none |

Go from `offline` to `relaunching` when connecting fails with "refused" or "no such file" three times in a row. The launcher finds out whether the server lives. Never delete the socket or the lock.

After every return to `live`: if `hello.instance` changed, drop live text, jobs and `status`, and repeat steps 5 and 6 of section 2.

### 3.2. Session

| `state` | `pausedFor`, `awaiting` | What the screen offers |
|---|---|---|
| `idle` | | Input line |
| `running` | | Live text, activity, steps `used`/`limit`, stop key. Input goes as `steer` or `queue` |
| `running` with `waiting` | | "waiting for <name> until 12:43", or "waiting for a free slot" |
| `paused` | `plan_confirmation`, `awaiting.kind: "plan"` | Plan form |
| `paused` | `escalation`, `awaiting.kind: "escalation"` | Question over the screen, options and free text |
| `paused` | `query_confirmation`, `awaiting.kind: "query"` | "Send this query to <provider>?" |
| `paused` | `user`, `restart`, `provider_error`, `step_limit` | Reason, "continue" (`resumeSession`) or a new message |
| `paused` | `refusal` | The provider refused. A new message |
| `ended` | | Read only. "Continue in a new session" (`createSession` with `continues`) |

Open a form because of `awaiting` in `getSession`, never because of an event. If `awaiting` disappears while a form is open, another client answered: close the form, keep what was typed, say so.

### 3.3. A command

```text
 idle ──key press──▶ sending ──2xx──▶ done
                       │  │
                       │  └─ 409/422 ──▶ show, back to idle            (new intention, new key)
                       ├─ 503 overloaded, 409 command_in_progress ──▶ wait ──▶ sending   (same key)
                       └─ no answer, 503 outcome_unknown ──▶ unknown ──▶ sending         (same key)
```

Make the `Idempotency-Key` when the person presses the key, not when the request is sent. While `sending` or `unknown`, the action is disabled and marked "sending…". After 2xx show the result from the response; do not wait for the stream.

## 4. Text

### 4.1. Cleaning

Apply this to every string right before it is printed, after joining and cutting:

1. Replace each code point of `Capabilities.text.replaced` by U+FFFD. That covers ESC and the other C0 and C1 controls, direction overrides, zero-width characters and line separators.
2. For one-line places replace line feeds and tabs by a space. For multi-line places keep line feeds, and expand tabs.
3. For `VerbatimText` show the code points instead of replacing them, for example `‹U+202E›` in a dim style. The person must see that something is there, because the text is evidence.
4. Cut by columns, not by code units, and never inside a grapheme.

Write styles yourself after cleaning, and reset them at the end of each segment. File names (`ProjectPath`) and URLs are `verbatim`, too.

Never print a string that did not pass through this function. A good way is a type that only the function can create, and components that accept no other.

### 4.2. Unverified text

Draw `WorkText` with a mark on every block that stays visible while scrolling, for example a coloured bar on the left and a heading `agent notes · unverified`. Underline the ranges in `marks`: numbers, citations and quotations bound to nothing. When a block is `truncated`, say so and offer the whole text (`getBlob`).

This applies to conversation, live text, tool summaries, escalation messages **and their options**, and search queries that wait for consent.

Copying a block to the clipboard should put `[unverified agent notes]` in front.

### 4.3. Styles in documents

| `style` | Drawn as |
|---|---|
| `model_text` | Plain |
| `quote` | In quotation marks that you draw |
| `cite` | Bracketed key. Selectable, leads to the evidence |
| `absence` | Plain, marked as a statement about a search |
| `kernel_mark` | Dim, the kernel speaks |
| `status` | Glyph, colour and word of the label |
| unknown | As `model_text` |

| Label | Suggested | Word that must appear |
|---|---|---|
| `verified` by `D` | green ✓ | verified [D] |
| `verified` by `M` | green ✓ | verified [M] |
| `verified` by `H` | green ✓ | verified [H] |
| `unverified` | yellow ? | unverified |
| `accepted_unverified` | yellow ! | accepted unverified |
| `authorial` | blue | authorial |
| `pending` | dim … | pending |
| `rejected` | red ✗ | rejected |

Show the class in brackets always. "Checked by a model" is a weaker statement than "checked by a rule", and the person has to see which it is.

### 4.4. Links

Build links only from a field named `url`, only for `http` and `https`, and only when the person asks. Show `host` next to a title that came from a web page. If you use OSC 8 hyperlinks, encode everything outside printable ASCII first.

## 5. Screens

The numbers are those of the design specification, section 10.4. Keys are suggestions; `1` to `6` for the screens, `j`/`k` or arrows to move, `Enter` to open, `Esc` to go back, `?` for help.

### 5.0. Status line, always visible

| Shows | From |
|---|---|
| Connection state, project name | connection, `getProject` |
| Session state, steps, what it waits for | `session` frames |
| Models of the roles; tokens and cost since start | `getProject`, `getSession` |
| Open queue items | `getProject`, later `listQueue` |
| Running jobs with progress; cancel with `cancelJob` | `listJobs`, `job` frames |
| Throttled or unreachable services | `status.upstreams` |

**Permanent warnings**, which no key can dismiss:

- "Auditor has the same family as the generator" or "family unknown", when `Document.auditor.relation` is `same` or `unknown`. "No auditor", when it is null.
- "No sandbox", when `Session.sandbox.active` is false or `status.warnings` has `sandbox_unavailable`.
- Every other entry of `status.warnings`, with its `message`.

### 5.1. Session

**Shows** the conversation, oldest at the top, newest at the bottom, with the input line below.

| Need | Operation |
|---|---|
| Sessions to choose from, new session | `listSessions`, `createSession` |
| Conversation, scrolling back | `listSessionItems` |
| State, open question, live text | `getSession` |
| Send, stop, continue | `sendInput`, `abortTurn`, `resumeSession` |
| Plan | `getPlan`, `confirmPlan` |
| Question of the agent | `answerEscalation` |
| Web query waiting for consent | `decideQuery` |
| Try again from an earlier point | `branchSession` |
| Result of a search line | `getSearch` |
| Whole text of a cut message | `getBlob` |

**Entries** by `kind`:

- `user_message`: the person. With `delivered: false` mark it "not read yet".
- `agent_message`: `WorkText`, section 4.2.
- `service_message`: what the kernel told the agent, dim, with its `origin`. Never drawn as a message of the person.
- `tool_call`: one line. `search` with its query, and "no answer from crossref" for registries that failed. `read` with the source. `write_section` and `revise` with one mark per line of `diagnostics` and the reasons of rejected lines. `shell` with command, exit code and changed files. `denied` and `failed` with the reason.
- `plan`, `escalation`, `pause`, `epoch`: a line each. An epoch is "the agent continues from a digest"; nothing disappears from the conversation.

**Sending.** While the session runs, `Enter` queues and another key steers. If the answer has `blockedBy`, say "the agent reads this after you have answered the question above". Text never confirms anything: when the person types "yes" with a plan open, send it as text and keep the form open.

**Stopping.** Send `abortTurn` with the `turn` from the last `session` frame. Show "stopping…" until the `session` frame changes. A shell command may take a few seconds to die. Jobs go on; say so if one runs.

**Plan form.** Fields for the question, the registries, years, inclusion and exclusion criteria, and the sections. Send only what changed. `Esc` closes the form without an answer. Text of a proposed plan was written by the model.

### 5.2. Document

**Shows** `renderDocument`, with labels from the segments, and the counters of `getDocument` on top.

| Need | Operation |
|---|---|
| Documents to choose from | `listDocuments` |
| Structure, counters, output state, last audit | `getDocument` |
| Text | `renderDocument` |
| Panel for a claim | `getClaim` |
| Passage and what is around it | `getFragment` |
| Tab "removed claims" | `listClaims` with `label=rejected` |
| Edit a claim | `editClaim` |
| Audit, build | `startAudit`, `startBuild`, then `getJob` |
| Another branch | `selectBranch` |

**Panel**, in this order: the claim. The passage, with `span` highlighted and one fragment before and after. The source line: title, year, access, `readAs`, identity, retraction status with `checkedAt`. The status vector, one line each for binding, source, checker, auditor and human, with model and family of both verifiers. Flags. Versions with their labels. Attempts.

- Draw `quote` as the words of the source. Draw `anchor` as text of the model: it is what the model claimed to find.
- If the passage cannot be loaded (`blob_missing`, `blob_corrupt`), show the error in its place and do not offer an approval.
- An unknown or missing part of the vector is written out: "not checked".
- `output.state: "modified"` needs a warning: somebody changed files in `out/`, and their text is bound to nothing. `startBuild` then answers `output_modified`; overwrite only after a clear yes.
- Edits are lines of the claim channel (`cm`). On `claim_checks_failed` keep the text in the editor and list the `problems`.

### 5.3. Queue

Section 6 describes it. Operations: `listQueue`, `getClaim`, `getFragment`, `recordDecisions`, `editClaim`, `changeGlossary`.

### 5.4. Sources

| Need | Operation |
|---|---|
| Table: ID, title, access, license, identity, retraction, versions, how often cited | `listSources` |
| Details, snapshots, checks, hidden text removed from a page | `getSource` |
| Read a source from its first passage on | `getFragment`, following `after` |
| Claims that cite it | `listClaims` with `source=` |
| Original file | `getBlob`, saved to a path the person names |
| Search log | `listSearches`, `getSearch` |
| Import from folder or Zotero | `importLibrary`, then `getJob` |
| Add web addresses | `addWebUrls` |

- `integrity.state: "clean"` is "no notice found, checked on <date> in <registries>". `unknown` is "not checked". Never print "not retracted".
- In a search, a registry without `count` did not answer. Write "no answer", never "0".
- **Identity of an imported file.** When D-ID is not `pass` and the person knows what the file is, offer `override` for the claims that cite it, with a reason (section 6.4). For a source nobody cites yet there is nothing to decide.
- **Import.** The first run sends nothing. Show `outbound.items` completely, with service and value, and ask. Only then repeat with `consent`.
- Files are never opened by a viewer automatically.

### 5.5. Release

| Need | Operation |
|---|---|
| Start or repeat the gate, follow it | `startRelease`, `getJob`, `job` frames |
| Obligations, statement, report | `getRelease` |
| Sign | `signRelease` |
| Bundle, and check it again | `exportBundle`, `verifyBundle` |

**Obligations.** Number first, then one line each. `resolve` says what to offer: `decide` opens the claim in the queue, `acknowledge` asks for a reason (`recordDecisions` with `acknowledge`), `rerun` offers the gate, `configure` explains that this document cannot be released in the present setup.

**Statement.** All five lists, completely, before the field for the signature: authorial claims, accepted unverified ones, overrides with reasons, removed claims, web sources. An empty list is shown as empty.

**Report.** Probes caught of total, with the interval and the words "sensitivity to synthetic distortions, not an error rate". The gap between checker and auditor. The bound from the sample, or "nothing reviewed yet". The families of both models.

**Signing.** Show the first eight hex digits of `documentHash` after `sha256:`. The person types them. Compare, then send the full `documentHash` and `basis` from the same answer. If `state` or `basis` changes meanwhile, empty the field. After the signature show the job until the bundle is there, with its path and hash.

A verification with `exit: 2` is not a success. Write "consistent, but some checks need texts that are not in the bundle", and list them.

A signed release can get `notices`, such as a source retracted later. Show them in red. The release stays signed.

### 5.6. Workspace

| Need | Operation |
|---|---|
| Files with hash and who changed them | `getWorkspace` |
| Versions of a file, content of one | `getWorkspaceHistory`, `getBlob` |
| Restore | `restoreWorkspaceFile` |
| Shell commands with exit code and output | `listShellRuns`, `getBlob` |

The heading says "agent's files · never a source". Output of commands is raw bytes: clean it like everything else. While a command runs, restoring answers `workspace_busy`.

### 5.7. Bibliography check

Not a screen of the specification, but the shortest way to something useful: `checkBibliography` with the content of a `.bib`, `.tex` or `.json` file, then `getJob`. Ask before `consentOnline: true`, because titles and DOIs go to registries. One line per entry; `inconclusive` is "could not be determined", never "fine". List `missingKeys`.

### 5.8. Ledger inspector

Optional, for debugging: `listLedgerEvents` shows events as recorded.

## 6. Reviewing with the keyboard

Most of the person's time is spent here. It has to be fast without making it possible to approve something unread.

### 6.1. Layout

List on the left, one line per item: kind, first words, label. On the right the open item with everything needed to decide: claim, passage with surroundings, verdicts with their reason and issue, source line. For an `inference` the premises with their labels come first, because the question is whether it follows from them. For `sample` the question is "does the passage support this?". Hide the verdicts there until the person has decided or asked for them, because the sample measures errors that the verdict would suggest away.

### 6.2. Keys

| Key | Decision | Needs |
|---|---|---|
| `s` | `sign` | everything visible, then `Enter` |
| `u` | `accept_unverified` | everything visible, then `Enter` |
| `o` | `override` | a reason, then `Enter` |
| `x` | `reject` | |
| `r` | `request_revision` | optional comment |
| `d` | `retract` | `Enter` |
| `c` | add a comment to the next decision | |
| `e` | edit the claim (`editClaim`) | |
| `Space` | mark for a batch | |

Show only keys in `allowedActions`. The comment field says "stored in the ledger, not shown to the agent".

### 6.3. The open item does not move

- The list may change under the person. The open item changes only by a key press. If its claim is named in `affected` or by a `claim.revised`, keep it on the screen, mark it "changed", and disable the approvals until the person reloads it with a key.
- After a decision go to the next item. Then **discard keys that were pressed before it was drawn**. Otherwise a second `s` meant for the last item signs this one.
- `s` works only when the claim and its passage are completely visible or have been scrolled through.

### 6.4. Sending

Approvals go one per request, with `version` and `basis` from the answer that was drawn:

```json
{
  "decisions": [
    {
      "decision": "sign",
      "claim": "01MAH22NJVWB3Z1A0FVAQ249FD",
      "version": 1,
      "basis": "sha256:b11fec48344fd87cbce79e7024b64e9a8f5320d5399ecd11c998830cf263ed46",
      "item": "01MAH22S50C7AXAB7YWT9KASR1"
    }
  ]
}
```

- Marked items can be rejected, retracted or sent back together: one request, at most `limits.decisionsPerRequest`. The confirmation shows how many and lists them.
- `override` may cover several claims if check and source are the same. Show all of them.
- To change a decision, send the new one with `replaces`.

### 6.5. When it fails

| Answer | Do |
|---|---|
| `decision_conflict`, `version_conflict` | "This claim has a new version." Load it, show what differs, wait |
| `decision_conflict`, `basis_changed` | "A check or a premise changed." Load it, mark the lines that differ, wait |
| `decision_conflict`, `already_decided` | Show who decided what and when; offer to replace it |
| `decision_conflict`, `claim_not_active` | "The claim was removed." Next item |
| `decision_not_allowed` | Load it, draw the new `allowedActions` |

Nothing of the request was recorded in any of these cases.

## 7. Errors and offline

The table in README 9 has every code and what to do. In general:

| Answer | Message | Retry |
|---|---|---|
| 400, 403, 405, 415, 422 | `message`, small, with `requestId` in the log | no |
| 401 | none | once, with the token read again |
| 404 | "no longer there" | no, read the list |
| 409 | specific to the code | after the person has looked |
| 429 | which limit | after `retryAfterMs`, once, then ask |
| 503 `starting`, `stopping` | state of the connection | yes, with random waits |
| 503 `read_only` | reason from `status` | no |
| 503 `overloaded` | "server busy" after the second attempt | up to 5 times, same key |
| 503 `outcome_unknown`, connection lost | "sending…" | same key, until there is an answer |
| 500 | "fault in the server, see log <requestId>" | queries once, commands with the same key |

Offline, everything on the screen stays readable. Drafts of messages, edits and comments stay in memory. Commands are blocked, not collected: a decision sent an hour later would no longer be what the person decided. When several clients are open, all of this holds for each of them; there is nothing special to do.

## 8. Load

- At most one request per projection in flight, 100 ms of collecting before reading again, `If-None-Match` always.
- Draw at most 30 times per second. Join deltas before drawing.
- Do not keep every ledger event. The conversation needs the visible part and one page around it.
- Draw long documents by section (`section=`) when they have more than some hundred claims.
- One stream per client.

## 9. Working without a server

[examples/README.md](examples/README.md) describes a mock of about a hundred lines: it answers the recorded requests and plays the recorded frames, including a lost connection, a conflict and an overload.

## 10. Acceptance checklist

The client is finished when all of these can be shown, with the mock or a real server.

**Truth**

- [ ] A message with `✓ verified` in green escape codes, in the text of the agent, appears as plain unverified text.
- [ ] Every block of `WorkText`, live text included, carries the word "unverified", also without colours and after scrolling.
- [ ] Every string in every screen passes the cleaning function. Test: put ESC, U+009B, U+202E and U+200B into every string field of the fixture; no such byte reaches the terminal.
- [ ] `VerbatimText` shows such characters as visible codes.
- [ ] An unknown label, style, flag, state, entry kind and event type do not crash, and none of them looks verified.
- [ ] `pending`, `inconclusive`, `unknown` and a registry without an answer have words of their own.
- [ ] The class `[D]`, `[M]` or `[H]` is visible next to every `verified` and `rejected`.
- [ ] The warnings of section 5.0 cannot be dismissed.

**Acting**

- [ ] `sign`, `accept_unverified`, `override`, `acknowledge`, plan confirmation and signature each need a key press of their own on a fully visible item.
- [ ] After `basis_changed` nothing is sent until the person presses a key again.
- [ ] Holding down `s` signs one item, not two.
- [ ] A claim that changes while it is open is marked, and approvals are disabled.
- [ ] No action exists that decides about claims without showing them.
- [ ] The word "yes" typed with an open plan sends a message and confirms nothing.
- [ ] The import shows the whole outbound list before it asks for consent.
- [ ] No screen offers to copy auditor or probe data into a message.

**Connection**

- [ ] The recorded break is survived: every `seq` is applied exactly once.
- [ ] A frame removed from the stream is noticed, and the client reconnects.
- [ ] `history_diverged` leads to a fresh start and a message, not to a loop.
- [ ] No prompt, sound or notification comes from a replayed event.
- [ ] A new `instance` clears live text and jobs.
- [ ] A lost answer is repeated with the same key and body.
- [ ] 45 seconds without a byte lead to a reconnect; waits are random and grow to 10 s.
- [ ] Offline and read-only block commands and keep drafts.
- [ ] A split of the byte stream at any position gives the same frames.

**Limits**

- [ ] No limit is written into the code.
- [ ] A missing operation hides its feature.
- [ ] 1,000 `delta` frames in a second do not slow down the keyboard.
- [ ] The client talks to nothing but the server.

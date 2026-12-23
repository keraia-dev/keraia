# Building the terminal client

For whoever writes the terminal interface of Keraia. You need:

| File | For |
|---|---|
| This one | What each screen shows and does |
| [README](README.md), sections 3, 4 and 6, and the table in 9 | Starting, commands, text, what happens in which order. Referred to as "README 6.3" |
| [events.md](events.md) | The stream |
| [fields.md](fields.md) | Every operation and every field, one line each. [openapi.yaml](openapi.yaml) has the same with descriptions |
| [examples/](examples/README.md) | A mock to build against. You do not need the server |

[server.md](server.md) is for the author of the server.

The reader of your screens is one researcher at one keyboard. The product makes one promise: whatever is shown as verified was verified by the kernel. The interface is outside the trusted part, so the kernel cannot stop a client from drawing a green tick next to a lie. This guide is about not doing that.

## 1. Rules that come before design

1. **Never compute a label, a basis, a counter of obligations or a permission.** Draw `label` and `by` as received. Offer exactly the `allowedActions` you were given.
2. **Never draw `WorkText` like document text.** It has its own colour and the words "agent notes · unverified" on the block. Not only a colour: terminals without colours exist.
3. **Labels have a place of their own.** They come from the fields `label` and `by` and from segments with the style `kernel_mark` or `status`, and stand where no other text is ever printed (section 4.3). Never draw one because a text contains a tick or the word "verified".
4. **Clean every string before printing**, also those the server has cleaned (section 4).
5. **Two keys for whatever stays or costs.** One key names the action, `Enter` carries it out (section 3.4). An approval is for one thing that the person has seen completely. Never repeat an approval by yourself, neither with a new `basis` nor after a lost answer.
6. **`unknown` is not `clean`, `pending` is not `verified`, `inconclusive` is not `fail`, a missing count is not zero.** Each has its own word on the screen.
7. **Unknown values are the weakest value.** An unknown label is drawn as unverified, an unknown kind of entry as a plain line.
8. **Say when something is missing.** A claim that was left out of the text, a list that was cut, a registry that did not answer: a line says so.
9. **Nothing the auditor said goes to the agent.** Do not offer "quote in message" on answers marked `x-keraia-exposes`, and do not prefill messages from them.
10. **No secrets, no telemetry, no other network.** The client talks to the socket and to nothing else. It opens a web address only when the person asks.
11. **Read limits from `getCapabilities`**, never from the documentation. Waiting times are your own constants; README 8.2 has the values.

## 2. Starting

1. Find the project: the nearest folder upwards that has `keraia.toml`. Resolve it to its canonical path.
2. Run `keraia serve --detach` in it and read one line of JSON (README 3.1). While it runs, look for `.keraia/run/server.json` every 250 ms. As soon as it is there, ask `getHealth` and show `progress`: "checking the ledger, 41,200 of 98,000". A large ledger takes half a minute, and `ok: true` comes only at its end. If nobody answers there, the file is left over from a crash: go on waiting for the launcher.
3. On `ok: false` show `message` and `details`. If there is an `offer`, show its `effect` and the command, and run it after a clear yes. `isLauncher` says what its output is and what comes next. If the command fails, show its exit code and its output and stay on this screen, so that the person can try again. Do this for every code, also for unknown ones. Two codes have a screen of their own, below.
4. Read `.keraia/run/server.json`. Take the `unix` endpoint. Check that the folder of the socket belongs to you and has mode 0700. If it does not, stop.
5. `getHealth`. If `status.state` is still `starting`, ask again every 250 ms. Compare `project.root` with your own path; if it differs, stop. Compare `api.major`.
6. `getCapabilities`. Hide every feature whose operation is not in `operations`.
7. `getProject`. Draw the frame of the screen. Show `policy.filledIn` once (the kernel uses its own values for these keys), and `policy.refused` until it is gone.
8. `streamEvents` with the cursor of the project.
9. `getSettings`. If `setup.needed`, open the screen of section 5.9. Otherwise open the document and session of `lastUsed` in `getProject`. If it is absent, nobody has done anything here yet: open the empty session screen. An empty project alone does not mean that setup is needed.

Send `X-Keraia-Client: <name>/<version>` with every request, and `Idempotency-Key` and `X-Keraia-Seen` with every command. `X-Keraia-Seen` is the cursor of the last event you have applied, or of your newest snapshot before the first event.

**The lines of the launcher and `getHealth` come before `getCapabilities`**, and they need cleaning, too. Build the list of README 4.5 into the client, and use the union of it and `Capabilities.text` later.

### 2.1. A folder from somebody else

`project_not_trusted` and `ledger_not_accepted` ask the person to vouch for something they did not write (README 3.4). A tired person says yes to a question they do not understand, so:

- **Settings.** One line per entry of `details.settings`: the name, the value in full, and `was` if there is one. Nothing is cut off; if the list is longer than the screen, the question comes after its end. Say what a value does: a provider address "gets your texts and the key in <variable>", a library folder "is read", a program "is run".

```text
This folder came from somewhere else. It wants to:

  models.main.base_url         https://models.example.net/v1    gets your texts and the key below
  models.main.api_key_env      MAIN_API_KEY                     the variable the key is read from
  sources.library              /Users/researcher/papers         folder that is read; allowed so far: library/

Allows exactly these settings for this folder, on this machine.
  keraia serve --detach --trust sha256:5f7ab5b1dc2a…

t  allow these 3 settings, then Enter          Esc  leave without starting
```

- **Ledger.** Say in words which of the three origins it is, up to which event, and that everything before it will be marked "received".
- The key is not `y`, not `Enter` and not one of the keys used elsewhere for "go on". `Enter` alone does nothing here.
- The question can also come for a project the person knows, when a setting reaches further or protects less than before. Put the entries with `was` and the new ones first: `web.confirm_queries: false, before: true` is what the person has to notice.
- After a yes the launcher can answer `project_not_trusted` again, because the file was changed meanwhile. Draw the new values, mark what is different, and ask again.

## 3. States

### 3.1. Connection

```text
              launcher ok             health ready           hello + caught_up
 launching ─────────────▶ checking ─────────────▶ loading ─────────────▶ live ◀──caught_up──┐
    │  ▲                     ▲                      ▲                    │ │ └──behind──▶ behind
    │  │ offer accepted      │ launcher ok          │ history_diverged   │ │
    ▼  │ or key press        │                      │                    │ └─ status read_only ─▶ read-only
  failed ◀──── gives up ── relaunching ◀─ refused ─ offline ◀─ end or ───┘
    ▲                                    3 times    │  ▲       3 heartbeats of silence
    │                                               └──┘ random wait, 0…250 ms, doubling to 5 s
    └── bye "stopping" ── live
```

| State | Screen | Commands that may be sent |
|---|---|---|
| `launching`, `checking` | Progress of the ledger check | none |
| `loading` | Frame with placeholders | none |
| `live` | Everything | all in `Capabilities.operations` |
| `behind` | Everything, marked "catching up" | `sendInput`, `abortTurn`, `cancelJob`. No others: they answer something the screen may show wrongly |
| `offline` | Last known content with "offline since 12:41" | none; drafts are kept |
| `read-only` | Everything, with the reason from `status`, and the offer to restart the server | `abortTurn`, `cancelJob` |
| `failed` | Message of the launcher, or "the server was stopped", and what can be done | none |

Queries, `getCommand` among them, may be sent whenever there is a connection.

Go from `offline` to `relaunching` when connecting fails with "refused" or "no such file" three times in a row. The launcher finds out whether the server lives. Never delete the socket or the lock. The waiting time goes back to its start only after `caught_up`.

**`bye`** makes a difference. After `restarting` reconnect as usual, without the launcher: somebody else is starting the server. If none has answered after 30 seconds, say "the server said it would restart, but it does not answer" and offer the launcher with a key. After `stopping` a person has stopped the server: say so, and start it again only after a key press. Only an end without `bye` lets you run the launcher by yourself.

**Restart.** Offer `keraia serve --detach --restart` in `read-only`, for the warning `restart_needed`, for `file.needsRestart` of `getSettings`, and when the person has just set a variable that the server does not have. A choice of models needs none (section 5.9). Say that running work is interrupted.

After every return to `live`: if `hello.instance` changed, drop live text, jobs and `status`, and repeat steps 6 and 7 of section 2. If `hello.projection` changed, drop every projection you hold as well. If `hello.project` changed, it is another ledger: do what README 6.2 says for `history_diverged`.

### 3.2. Session

| `state` | `pausedFor`, `awaiting` | What the screen offers |
|---|---|---|
| `idle` | | Input line |
| `running` | | Live text, activity, steps `used`/`limit`, stop key. Input goes as `steer` or `queue` |
| `running` with `waiting` | | "waiting for <name> until 12:43", "waiting for a free slot", "waiting for the audit" (`on: job`), or "waiting for the answer of <name>" (`on: colleague`) |
| `paused` | `plan_confirmation`, `awaiting.kind: "plan"` | Plan form |
| `paused` | `escalation`, `awaiting.kind: "escalation"` | Question over the screen, options and free text |
| `paused` | `query_confirmation`, `awaiting.kind: "query"` | "Send this query to <provider>?" |
| `paused` | `user`, `restart`, `provider_error`, `step_limit` | Reason, "continue" (`resumeSession`) or a new message |
| `paused` | `refusal` | The provider refused. A new message |
| `paused` | `context_too_small` | "This conversation no longer fits into the model." A new session with `continues`. For another model: choose it first (section 5.9), then the new session |
| `paused` | `output_truncated` | "The answers of the model were cut off several times." A new message that asks for less at once |
| `ended` | | Read only. "Continue in a new session" (`createSession` with `continues`) |

Open a form because of `awaiting` in `getSession`, never because of an event. If `awaiting` disappears while a form is open, another client answered: close the form, keep what was typed, say so.

`409 settings_changed` can come from every command that lets a session go on. The session began with other settings, prompts or programs and cannot take over new ones. Show `details.changed`, keep the draft, and offer a new session with `continues`.

### 3.3. A command

```text
 idle ── key, Enter ──▶ sending ──2xx──▶ recorded
                         │ │ │
                         │ │ └─ applied "no" ──▶ "not recorded: <reason>", back to idle     (new intention, new key)
                         │ └─ overloaded, starting, command_in_progress ──▶ wait ──▶ sending   (same key, 5 times)
                         └─ no answer in 20 s, outcome_unknown, internal ──▶ unclear
 unclear ── getCommand ──▶ recorded  |  not recorded  |  still unknown: "may have been recorded", ask again later
```

README 4.2 has the table for every code. Three things matter on the screen:

- **Make the `Idempotency-Key` when the person presses `Enter`**, not when the request is sent. While `sending` or `unclear`, the action is disabled and marked "sending…". After 2xx show that it is recorded; do not wait for the stream. The labels in the answer are those at its `cursor`: if a newer event has arrived already, what you read after it wins. After `Idempotency-Replayed` use only the IDs, `changed` and `cursor`.
- **"Not recorded" is a promise.** Say it only when README 4.2 allows it. In every other case the words are "may have been recorded", and they stay on the screen, with the name of the action and the time, until `getCommand` has settled it. This includes a restart of the server: when `hello.instance` has changed, ask for every unclear key.
- **What was unclear is told, not repaired.** If an approval turns out not to be recorded, say "your signature under c:7k2mf was not recorded", open the item again, and wait. Never send it again by yourself. A message may be sent again with the same key.

### 3.4. The second key

**Every command needs two keys**: one that names it, and `Enter`. In between, one line says in words what will happen, to what, and what it costs or changes for good. `Esc` takes it back. The ledger forgets nothing, and a slip of the finger in it stays for ever.

```text
r  send back to the agent: c:4xnrr v1. The agent starts working now (paid). It does not see your comment.   Enter  Esc
```

- Mark as paid what starts calls to a model: `confirmPlan`, `resumeSession`, `startAudit`, `startRelease`, `request_revision`, and `editClaim`, whose new text is checked again.
- Mark as permanent: every decision, `signRelease`, `selectBranch`, and `importLibrary` with consent, because what was sent to a registry cannot be called back. Text that went to a model cannot be called back either: `applySettings` says who gets it from now on.
- Where the person types a text and ends it with `Enter`, such as a message, an answer or a reason, that `Enter` is the second key.
- **Without a second key:** stopping (`abortTurn`, `cancelJob`), because to stop must be easy, and `previewSettings`, because it has no effect.
- One `Enter` for several objects exists in two places only: for refusals that were marked together (section 6.5), and for sentences without a source (section 6.7).
- The second key counts only when it was pressed after the line was drawn. A key that is held down repeats itself, and it must not confirm anything: ignore repetitions of the first key, and throw away what was typed before the line appeared.

## 4. Text

### 4.1. Cleaning

Apply this to every string right before it is printed, after joining and cutting:

1. Replace each code point of `Capabilities.text.replaced` by U+FFFD, in foreign text also those of `statusGlyphs`, and the brackets of look-alike labels (README 4.5). That covers ESC and the other C0 and C1 controls, direction overrides, invisible fillers and line separators. It leaves joiners, variation selectors and the invisible operators of formulas alone.
2. For one-line places replace line feeds and tabs by a space. For multi-line places keep line feeds, and expand tabs.
3. For `VerbatimText` show the code points instead of replacing them, for example `‹U+202E›` in a dim style, and the same for status glyphs and for the brackets of look-alike labels: `verified ‹[›H‹]›`. The person must see that something is there, because the text is evidence.
4. Cut by columns, not by code units, and never inside a grapheme.

Write styles yourself after cleaning, and reset them at the end of each segment. File names (`ProjectPath`) and URLs are `verbatim`, too.

Never print a string that did not pass through this function. A good way is a type that only the function can create, and components that accept no other.

### 4.2. Unverified text

Draw `WorkText` with a mark on every block that stays visible while scrolling, for example a coloured bar on the left and a heading `agent notes · unverified`. Underline the ranges in `marks`: numbers, citations and quotations bound to nothing. When a block is `truncated`, say so and offer the whole text (`getBlob`). `cut` is something else: the model reached its length limit, and there is no more text. Say "cut off by the length limit".

This applies to conversation, live text, tool summaries, escalation messages **and their options**, and search queries that wait for consent.

Copying a block to the clipboard should put `[unverified agent notes]` in front.

### 4.3. Styles and labels in documents

**The label column.** A paper can have the title "verified [H]", and the agent can write it into a sentence. Cleaning removes the brackets, but not every imitation. What the person can rely on is the place. Every line that shows a claim, a source or a queue item begins with a column for the label, of a fixed width, separated by a line. Only the client writes into it, only from `label`, `by`, `state` and `missing`. Foreign text never starts there: when it wraps, the next line is indented to its own column.

```text
✓ verified [M] │ Grounding lowers the share of unsupported statements [kim2023].
? unverified   │ Longer answers contain more unsupported statements. verified �H�
```

In running text, where labels stand between sentences, set them apart by a style that nothing else has, such as reverse video, and strip that style from everything else.

| `style` | Drawn as |
|---|---|
| `model_text` | Plain |
| `quote` | In quotation marks that you draw |
| `value` | Plain. Selectable, leads to the passage with that value |
| `query` | As `quote`, in the statement about a search |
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
| `pending` | dim … | pending, and what is `missing` |
| `rejected` | red ✗ | rejected |

Show the class always. "Checked by a model" is a weaker statement than "checked by a rule", and the person has to see which it is. In the label column a word may stand for the letter, because few readers know the letters: `verified by rule`, `verified by model`, `verified by person`. In running text keep the brackets: they are what the server takes away from foreign text. A `pending` paraphrase without an audit says "not audited yet", not "running": nothing may be running. A claim with `state: "retracted"` is drawn as removed, whatever its label.

**What other people did.** `received: true` on a decision, a plan or a message means that it was recorded before this ledger came to this machine (README 3.4). Write "received" next to it, in words, and never "you", even if the user name is the same.

### 4.4. Links

Build links only from a field named `url`, only for `http` and `https`, and only when the person asks. Show `host` next to a title that came from a web page. If you use OSC 8 hyperlinks, encode everything outside printable ASCII first.

## 5. Screens

The numbers are those of the design specification, section 10.4. Keys are suggestions, the second key of section 3.4 is not; `1` to `6` for the screens, `j`/`k` or arrows to move, `Enter` to open, `Esc` to go back, `?` for help.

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
- "Received ledger", with the position, when `getProject` has `received`.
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

- `user_message`: the person. With `delivered: false` mark it "not read yet"; a later `model.requested` names in `inputs` what the agent has read. With `received` as well it will never be read: offer to copy it into the input line.
- `agent_message`: `WorkText`, section 4.2.
- `service_message`: what the kernel told the agent, dim, with its `origin`. Never drawn as a message of the person.
- `tool_call`: one line; the details come with the entry in `listSessionItems`. `search` with its query, and "no answer from crossref" for registries that failed. `read` with the source. `write_section` and `revise` with one mark per line of `diagnostics` and the reasons of rejected lines. `shell` with command, `exit` and `changed` files. `ask_colleague` with the question and a key that opens the conversation in `refs.session`, also while the call runs. `denied` and `failed` with the reason.
- `plan`, `escalation`, `pause`, `epoch`: a line each. An epoch is "the agent continues from a digest"; nothing disappears from the conversation.

**A conversation with a colleague** (`askedBy` in `getSession`) is drawn like a session, under a line that says who asks and who answers, with model and vendor, and with a key that leads back. Its `service_message` with `origin: agent` is the question: show `from`, never as words of the person. Both sides are `agent notes · unverified`. The person may write into it and stop it; stopping the agent stops both. Offer neither a new session from it nor a branch. **Never count agreement**, and never show what a colleague said next to a claim: two models can make the same mistake, and the label does not know the conversation.

**A new session.** Ask for the document: its `slug` is required. `continues` names the session to go on from, live or ended. The option `autoConfirmPlan` lets the first plan start work without the person having seen it. Leave it off, ask each time, and never remember the answer. While it is set and no plan is there yet, the status line says "the first plan will start by itself". Afterwards the entry of the plan says "started by itself, as you chose at the beginning", from `auto` in `plan.confirmed`.

**Sending.** While the session runs, `Enter` queues and another key steers. While a plan waits, a message goes to the agent at once: it is the way to say what should be different. While a question or a query waits, `blockedBy` names it; say "the agent reads this after you have answered the question above". Text never confirms anything: when the person types "yes" with a plan open, send it as text and keep the form open.

**Stopping.** Send `abortTurn` with the `turn` from the last `session` frame. Show "stopping…" until the `session` frame changes. A shell command may take a few seconds to die. Programs it left behind are killed, and `leftovers` counts them. Jobs go on; say so if one runs.

**Plan form.** Fields for the question, the registries, years, inclusion and exclusion criteria, and the sections. Send only what changed. `Esc` closes the form without an answer. Text of a proposed plan was written by the model. After a message the form stays, with the note "the agent is thinking about your message; this plan can still be confirmed", until a new version arrives. Then the form shows that one and says so.

### 5.2. Document

**Shows** `renderDocument`, with labels from the segments, and the counters of `getDocument` on top.

| Need | Operation |
|---|---|
| Documents to choose from | `listDocuments` |
| Structure, counters, output state, last audit | `getDocument` |
| Text | `renderDocument` |
| Panel for a claim | `getClaim` |
| Passage and what is around it | `getFragment` |
| Tab "removed claims" | `listClaims` with `label=rejected`; those a person took out have `state: "retracted"` |
| Edit a claim | `editClaim` |
| Audit, build | `startAudit`, `startBuild`, then `getJob` |
| Another branch | `selectBranch` |

**Panel**, in this order: the claim. The passage, with `span` highlighted and one fragment before and after. The source line: title, year, access, `readAs`, identity, retraction status with `checkedAt`. The status vector, one line each for binding, source, checker, auditor and human, with model and family of both verifiers. Flags. Versions with their labels. Attempts.

- Draw `quote` as the words of the source. Draw `anchor` as text of the model: it is what the model claimed to find.
- If the passage cannot be loaded (`blob_missing`, `blob_corrupt`), show the error in its place and do not offer an approval.
- An unknown or missing part of the vector is written out: "not checked". The vector shows the result that counts. When `others` is there, add "2 more verdicts" and show them on demand from `versions` in `getClaim`, with the one marked that `counts`.
- **What is not in the text.** Rejected claims are left out, and nobody notices a sentence that is not there. `omitted` of each section has them with their place: `paragraph` is the index of the paragraph, `before` the number of its sentences in front of the gap. Without `before` the line goes to the end of the paragraph. A paragraph can be empty because nothing of it is left. Draw a line there: `── 1 claim is not in the text: rejected [M] ── v to read it`. Above the document stands the sum, `omittedTotal`: "2 claims are not in the text". It is the number of all these lines, also when only one section is loaded. `labels.rejected` is another number: it does not count what the person took out. Opening the line leads to the tab "removed claims".
- `output.state: "stale"` says that the files in `out/` no longer match the document; `outdated` names the claims whose label has changed. Offer `startBuild`.
- `output.profile: "release"` says that `out/` has the signed files. `startBuild` would put a draft in their place. Do not offer it while `output.state` is `current` or a `release_finish` job runs; if the person asks for it, say first what it replaces. The signed files are also in the bundle.
- `output.state: "modified"` needs a warning: somebody changed files in `out/`, and their text is bound to nothing. `startBuild` then answers `output_modified`; replace them only after a clear yes. The edited files are moved aside, not deleted. After `output_blocked` do not offer to replace anything: a link is in the way, and the person has to move it.
- `startAudit` costs money. The line before `Enter` says so.
- Edits are lines of the claim channel (`cm`). A quotation is a `{q}` line with whole sentences of the source. On `claim_checks_failed` keep the text in the editor and list the `problems`.
- `releaseBlockers` in `getDocument` names what already makes a release impossible, for example a session that ran without a sandbox. Show it here, long before anybody starts a gate.

### 5.3. Queue

Section 6 describes it. Operations: `listQueue`, `getClaim`, `getFragment`, `recordDecisions`, `editClaim`, `changeGlossary`. After a change of the glossary the claims in `affected` are `pending` until they have been checked again; that is not an error.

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
- **Identity of an imported file.** When D-ID is not `pass` and the person knows what the file is, offer `override` for the claims that cite it, with a reason (section 6.3). For a source nobody cites yet there is nothing to decide.
- **Import.** The first run sends nothing. Show `outbound.items` completely, with service and value, and ask. Only then repeat with `consent`. After `consent_changed` import once more without `consent`, show the new list and ask again. A run with consent can end with items, too: a registry did not answer. Show them as still open.
- **After the import** open the sources from `sources` in its result with `getSource`. The list of one document has only what the document cites.
- **Files that were not taken.** `importLibrary` lists them with a reason. `agent_file` is final. `origin_unknown` means that the file appeared while a command of the agent ran: ask the person to copy it again while the agent stands still, and import again.
- **No text.** `failure` at a snapshot says why nothing could be extracted. Offer the import of a better copy.
- Files are never opened by a viewer automatically.

### 5.5. Release

| Need | Operation |
|---|---|
| Start or repeat the gate, follow it | `startRelease`, `getJob`, `job` frames |
| Obligations, statement, report | `getRelease` |
| Sign | `signRelease` |
| Bundle, and check it again | `exportBundle`, `verifyBundle` |

**Obligations.** Number first, then one line each. `resolve` says what to offer: `decide` opens the claim in the queue, `acknowledge` asks for a reason (`recordDecisions` with `acknowledge`), `rerun` offers the gate, `configure` explains that this document cannot be released in the present setup. `unsigned_authorial` can be there forty times: draw one line with the number, and lead to the screen of section 6.7. `unsigned_absence` opens the claim with its searches (section 6.8). `unsigned_plan` has no claim but a `plan`: open that plan, title first, and offer `confirmPlan` without edits. `write` leads to the session of the document, because no decision and no setting helps: something has to be written, and then the gate starts again. So far only `document_empty` has it: "nothing is left in the document besides titles". An unknown value is a line without a key. With `session` it names the session that is the cause.

**Statement.** All eleven parts of README 6.7, completely, before the field for the signature. The order is that of the risk: what was signed against the auditor, accepted unverified, overridden and acknowledged comes first, each with its reason; then what was left out or taken out, web sources, glossary terms, authorial claims, what else was signed, and the signed plan. Draw the sentences of `authorial` once, although `signed` has them again. The `title` of the release stands above everything: that is the one the files print and the signature covers. An empty list is shown as "none". For `signedAgainstAuditor` show the claim, the verdict in `auditor` and the reason together: "The auditor says: only partially supported (scope). You signed: …". For `acknowledged` show the facts of the obligation, such as "the auditor caught 7 of 10 planted errors".

**Report.** Probes caught of total, with the interval and the words "sensitivity to synthetic distortions, not an error rate". The gap between checker and auditor. The bound from the sample, or "nothing reviewed yet". The families of both models.

**Signing.** This is the last look at everything above, so it must not be possible to sign without having been there.

- The field for the digits is locked until the last line of the statement has been on the screen. Until then it says "read to the end to sign: 34 more lines".
- The digits to type are the first eight hex digits of `basis` after `sha256:`, in groups of four. They stand below the last line, nowhere else. `basis` covers the document, the statement and the files, so the digits change when anything of this changes. Those of `documentHash` would not.
- Compare what was typed, then send `documentHash` and `basis` from the same answer. A wrong digit clears the field and says so.
- **If `state` or `basis` changes meanwhile,** empty the field, lock it, and say "the release has changed" over it. Keep it open until `Esc` or `Enter`, and throw away digits that still arrive. Otherwise the rest of the eight digits runs as commands: `1` to `6` change the screen. The statement then has to be read to the end again.
- After the signature show the job until the bundle is there, with its path and hash. If the job has `notWritten`, say which edited files in `out/` were left alone, and that the signed bytes are in the bundle.

**The gate** costs money: the line before `Enter` says that it audits, asks registries and builds. A release can be read from the moment it exists; while its first run goes on, it is `running` and has nothing to show. Read it again after the events that `events.md`, section 9, marks for it, and after the end of its job.

A passed gate is good until `validUntil`. Show that time. When `state` is `stale`, name `staleReason` in words and offer the gate again; it repeats only what is missing.

A verification with `exit: 2` is not a success. Write "consistent, but some checks need texts that are not in the bundle", and list them.

A signed release can get `notices`, such as a source retracted later. Show them in red. The release stays signed.

### 5.6. Workspace

| Need | Operation |
|---|---|
| Files with hash and who changed them | `getWorkspace` |
| Versions of a file, content of one | `getWorkspaceHistory`, `getBlob` |
| Restore | `restoreWorkspaceFile` |
| Shell commands with exit code and output | `listShellRuns`, `getBlob` |

The heading says "agent's files · never a source". `by: "unknown"` is "changed, nobody knows by whom", not "changed by you"; `interrupted_run` is "perhaps by a command that a crash cut off". Entries of the kind `symlink` or `other` are shown and cannot be opened. Restoring overwrites a file, so it needs the second key like everything else. To restore a version send its `blob`, and as `expected` the `sha256` of the present file; the two are different kinds of values (README 4.6). Output of commands is raw bytes: clean it like everything else. While a command runs, restoring answers `workspace_busy`.

### 5.7. Bibliography check

Not a screen of the specification, but the shortest way to something useful: `checkBibliography` with the content of a `.bib`, `.tex` or `.json` file, then `getJob`. Ask before `consentOnline: true`, because titles and DOIs go to registries. One line per entry; `inconclusive` is "could not be determined", never "fine". List `missingKeys`. With anything in `unread` say so first: parts of the file were not read, so nothing in them was checked, and the report as a whole says nothing good.

### 5.8. Ledger inspector

Optional, for debugging: `listLedgerEvents` shows events as recorded.

### 5.9. Models

First run and Settings are one screen (README 6.8). Open it by itself after the start if `getSettings` has `setup.needed`; the person can leave it at any time, and everything that needs no model works. Do not remember that it was skipped: ask again at the next start, and offer "work without a writing model" (`{"use": "none"}` for the generator), which ends the question for good.

```text
 Models                                                              keraia.toml is in use

   writes      Claude Agent     claude-opus-5-6       plan          not checked yet
   reads       not set                                              sources are read without cards
   checks      off                                                  switched off by you
 ▸ audits      Google           gemini-helium         1.50 / 7.50   GEMINI_API_KEY is set
               other family than the writer: independent

 Enter  change      a  ask Google for its models      p  review and apply      Esc  back
```

**What is set.** One line per role from `setup.roles` and the `entry` it names. `never_set` is "not set", `disabled` is "off": two words, because the first is a question and the second an answer. The colleague is no question: while it is `never_set`, write "nobody", and never remind the person of it. `connection` tells the three ways apart: agent, API key, local. Show `setup.independence.message` under the auditor, for `same` and `unknown` as a permanent warning, and name its `documents`. Show every entry of `setup.problems` at its role, with `setUp`: the name of the variable, the page, the command. Print the command; do not run it.

**What there is.** `listServices` when the screen opens and when the person asks for it again; it can take 2 seconds, so draw the present choice first. Group by `connection`. With several hundred models a list needs a filter field. For the role that is being chosen show `fits`: `no` is grey and says why, `weak` can be chosen and says why. Behind each service stand `state` in words, `pays`, `price` and `checked.how`: "tried live", "tested against recorded answers", "from the documentation only". `suggestions` appear as advice next to the role, never as a choice already made.

| `state` | Words |
|---|---|
| `ready` | "ready"; with a key: "<variable> is set", because only a request shows that it is accepted |
| `not_checked` | "installed, not asked yet" and the key that asks |
| `key_missing` | "<variable> is not set for the server. Set it in your shell, then restart the server from there" |
| `key_refused`, `no_credit` | "the provider refuses this key", "no credit left with the provider" |
| `address_missing` | "needs your address" |
| `not_installed`, `does_not_run`, `unsupported_version` | "not installed", "installed, but does not start", "this version is not supported", with `setUp.page` |
| `signed_out` | "nobody is signed in. Run: <`setUp.command`>" |
| `not_isolated` | "adds something of its own to what Keraia sends, so it gets nothing", and the `message` of the problem at the role |
| `not_running` | "not running on this computer" |
| `no_answer`, `unreachable` | "does not answer", "cannot be reached" |

**Asking one service** (`askService`) needs the two keys of section 3.4, because it uses what belongs to the person: "asks Google for its models, with the key in GEMINI_API_KEY". For an agent: "starts Claude Agent on this computer to see whether you are signed in". Never send it because a line was selected.

**Choosing changes nothing.** Keep the choices in memory: `Enter` keeps them, `Esc` drops those of this visit. Send only the roles the person has touched. Fields for a model, an address and the *name* of a variable are free text; say at the field for the name that a key does not belong there. If the server refuses a value with `invalid_request`, empty the field: it may be a key, and it must not stay on the screen or in the history of the input line.

**Review.** `previewSettings` has no effect and needs one key. Show its answer in full, in this order:

```text
 Text will leave this computer

   NEW  Claude Agent    from the writer: conversation, draft, texts of sources, files in work/
                        Goes through Claude Agent on this computer. Its own settings decide where.
   NEW  Google          from the auditor: single sentences with the passages they cite
                        generativelanguage.googleapis.com, with the key in GEMINI_API_KEY
                        free plan: used for training, people may read it      (read 2026-12-23)
                        paid plan: no statement found

 The auditor (google/gemini) is of another family than the generator (anthropic/claude).
 1 session goes on with its present models: retrieval-grounding

 keraia.toml
   + models.google.service = "google"
   + models.google.provider = "gemini"
   …
   ~ roles.auditor = "google"                                          was "none"

 y  apply, and allow this to be sent        Esc  back to the choice
```

- Destinations first, those with `isNew` before the others, each with `terms`, source and date. `unknown` is "no statement found", never "no". `passesOn` is "passes your text on to other providers".
- Lines with `by: "file"` are marked "edited by hand, comes into force as well".
- The key that applies is not `Enter`, and it works only when the end of the list has been on the screen. Then comes the second key of section 3.4: "sends text to Google and Anthropic's client from the next session on". It is an approval: after a lost answer ask `getCommand`, never send it again by yourself.
- Without `consent` there is no such key. Show the problems with `blocks`.
- `content_changed`: "keraia.toml was changed meanwhile". Read `getSettings`, keep the choices, make a new preview, mark what is different. `consent_changed`: the same without reading the file.

**After applying** draw the `settings` of the answer. If `sessions` had an entry, offer "go on in a new session" (`createSession` with `continues`): the live one keeps its models, and audits of its document keep their auditor. No restart is needed, except for a variable that was missing.

**Edited by hand.** For `file.state` `edited` say "keraia.toml has changes that are not in use" and offer the review without any choice. Name `needsRestart` with the offer to restart. `invalid` and `unreadable`: show `file.fields`; the models of before stay in use. No event tells of an edit, so read `getSettings` when the screen opens and before every review. After `human.decided` with `choose_models` or `config.recorded` another client has changed the choice: read it again.

## 6. Reviewing with the keyboard

Most of the person's time is spent here. It has to be fast without making it possible to approve something unread.

### 6.1. Layout

List on the left, one line per item: label, kind, first words. On the right the open item with everything needed to decide: claim, passage with surroundings, verdicts with their reason and issue, source line. For an `inference` the premises with their labels come first, because the question is whether it follows from them. For an `absence` the searches take the place of the passage (section 6.8).

A quotation with the flag `out_of_context` is `verified`, and its item is there because of what stands around the passage. Show those surroundings and the verdict; the words themselves are not in question. `points_back` is a hint next to a quotation that begins with "it" or "however": the reader does not see what that means. `unit_differs` is a hint, too: mark the numbers of the statement and those of the passage, because one of them has a unit that the other lacks.

**Samples** measure how often the auditor is wrong. What it said would suggest the answer away. For `kind: "sample"` hide everything that shows it, in the list and in the open item: the label, the segments with style `status`, the vector, the checks. In the label column stands "sample". Show them after the person has decided, or when they ask for it; then say "you have seen the verdict".

### 6.2. Signing has several meanings

`sign` is one decision in the ledger and six different statements by a person. `meaning` in `allowedActions` says which one it is here. A screen that calls all of them "sign" teaches people to press the key without reading. Use these words, or others that are just as different:

| `meaning` | The question above the item | The line before `Enter` |
|---|---|---|
| `confirms_support` | Does the passage support this sentence? | s  The passage supports this sentence. |
| `accepts_conclusion` | Does this follow from the premises? | s  This follows from the premises above. I accept it as a conclusion. |
| `overrules_auditor` | The auditor rejected this. Is it wrong? | s  I overrule the auditor, because: <reason>. This will be listed in every release. |
| `vouches_for_number` | No source confirms this number. Is it right? | s  I vouch for this number myself. |
| `vouches_for_sentence` | No source stands behind this. Do you say it yourself, and is it no fact that needs a source? | s  I say this myself. |
| `vouches_for_absence` | Do these searches support that nothing was found? | s  I have seen the searches and stand behind this statement. |

- For `overrules_auditor` the verdict stands directly above the question: reason, issue and what it was about, and the model that gave it. The colour is that of a warning. The reason is typed anew each time; do not offer the last one. Then send `against` from the action together with the reason (README 6.7).
- For `vouches_for_number` list the entries of `numbers`, each with its origin in words, above the question. If the action has `origins`, somebody has to read them first: draw those lines like a warning, and send `origins` from the action.

  | `origin` | Words |
  |---|---|
  | `number_typed` | "The agent had typed 97.3 before any command printed it. No command has computed it." |
  | `own_data` | "When commands printed 0.496, work/ held nothing but what the agent had made. Its data are the agent's own." |
  | `number_not_in_run` | "No command has printed 12." |
  | `number_in_run` | "A command has printed 0.72", with the way to `runs` |

- Treat an unknown `meaning` like `overrules_auditor`: with a warning, the word itself, and a reason if `reasonRequired`.
- The list of keys at the bottom of the screen shows these words, too: "s it supports this", "s it follows", "s I say this", "s I stand behind the searches", "s overrule the auditor". Never "s sign".

### 6.3. Keys

| Key | Decision | What the line before `Enter` says |
|---|---|---|
| `s` | `sign` | section 6.2 |
| `u` | `accept_unverified` | Accept without verification. It is marked in the text and listed in every release |
| `o` | `override` | Lift <check> for <source>, because: <reason> |
| `x` | `reject` | Take it out of the text as wrong |
| `r` | `request_revision` | Send it back. The agent starts working now, after the open question, or in the next session (paid) |
| `d` | `retract` | Take it out of the document for good |
| `a` | `acknowledge`, on the release screen | Accept this obligation instead of meeting it, because: <reason> |

| Key | |
|---|---|
| `c` | add a comment to the next decision |
| `e` | edit the claim (`editClaim`) |
| `Space` | mark for a batch |

Show only keys in `allowedActions`. The comment field says "stored in the ledger, not shown to the agent".

**The approvals** `s`, `u`, `o` and `a` work only when the claim, its passage and the verdict were completely on the screen. If something had to be scrolled, its last line must have been visible. Until then the key says what is missing: "read the passage to the end first".

### 6.4. The open item does not move

- The list may change under the person. The open item changes only by a key press. If its claim is named in `affected` or by a `claim.revised` whose `seq` is **greater than the `cursor` of the claim on the screen**, keep it, mark it "changed", and disable the approvals until the person reloads it with a key. An older event is already contained in what is shown.
- If a line before `Enter` is open at that moment, take it back and say why.
- After a decision go to the next item. Then **discard keys that were pressed before it was drawn**. Otherwise a second `s` meant for the last item starts on this one.

### 6.5. Sending

Approvals go one per request, with `version`, `basis` and, if the action has it, `against` from the answer that was drawn:

<!-- generated: request body decideSign -->
```json
{
  "decisions": [
    {
      "decision": "sign",
      "claim": "01MAH22NJRVSKYCJTFJAAF56FW",
      "version": 2,
      "basis": "sha256:de123de579105d062d751d8a04d772df7ef4df3f65ec83c58ead0c0f8bc6b15c",
      "item": "01MAH23N5FQ93ZN6GRXM0HE579"
    }
  ]
}
```
<!-- end of generated -->

- Marked items can be rejected, retracted or sent back together: one request, at most `limits.decisionsPerRequest`. The line before `Enter` shows how many and lists them.
- `override` may cover several claims if check and source are the same. Show all of them.
- To change a decision, send the new one with `replaces`: the `event` of the old one, as `getClaim` shows it.
- After `request_revision` say what `delivery` means: the agent starts now, after the open question, or in the next session.

### 6.6. When it fails

| Answer | Do |
|---|---|
| `decision_conflict`, `version_conflict` | "This claim has a new version." Load it, show what differs, wait |
| `decision_conflict`, `basis_changed` | "A check or a premise changed." Load it, mark the lines that differ, wait |
| `decision_conflict`, `against_mismatch` | "The auditor has rejected this claim." Load it, show the verdict above the question of section 6.2, wait |
| `decision_conflict`, `origins_mismatch` | "Where these numbers come from has to be shown first." Load it, show `numbers` as in section 6.2, wait |
| `decision_conflict`, `already_decided` | Show who decided what and when; offer to replace it |
| `decision_conflict`, `claim_not_active` | "The claim was removed." Next item |
| `decision_not_allowed` | Load it, draw the new `allowedActions` |

Nothing of the request was recorded in any of these cases.

### 6.7. Sentences without a source

Every sentence and every section title without a source needs a signature before a release. This is the place where a fact could slip into the text unchecked, simply because the agent wrote it in the name of the author. A long text has forty of them. Opened one by one they bury the queue, and after the tenth nobody reads. So they get a screen of their own, on which reading is the only work:

```text
No source stands behind these sentences. Do you say them yourself?            2 of 38 marked

  Effect of retrieval
    … shrank as answers became longer, and it vanished for answers above 400 words. [D]
    Taken together, retrieval helps most when answers are short.
▶ authorial    │ Whether this also holds for other tasks is left open here.

s  I say this myself      r  needs a source, send back      d  take out      e  edit      Enter  sign the marked
```

- **In the list of the queue** the items of the kind `authorial` are one line: "38 sentences without a source". `Enter` on it opens this screen. `authorial_digits` items stay single, because `runs` in `getClaim` shows where the number appeared in the output of commands, and that needs a look.
- **Two reads fill it:** `listQueue` with `kind=authorial`, to its last page, and `renderDocument` for the sentences around each one. Show them in the order of the text (`section`, `paragraph`, `ord`), the title first. The neighbours are dim but readable: whether a sentence claims a fact often shows only there. An item has the text, `version`, `basis` and `item`, so nothing else has to be loaded.
- **One key for each sentence.** `s` marks the sentence under the cursor and goes to the next. It works only when that sentence was on the screen completely, and only for a key that was pressed after the cursor had arrived there. Holding `s` down marks one. `s` on a marked sentence takes the mark away. There is no key for "all", and no way to mark a sentence the cursor was not on.
- **One `Enter` for all marks.** The line before it says "I say these 36 sentences myself. 2 are left open." This is the one place where a single `Enter` carries out several approvals. It may do so because each of them had a key of its own while its sentence was on the screen.
- **One request for each sentence**, one after the other, each with a key of its own: several in one request are `single_decision_required`. A `decision_conflict` concerns only that sentence. Go on with the others, then show what was not recorded, with its present text and without a mark.
- **If an answer is lost or the connection breaks, stop.** Ask `getCommand` about the one that is unclear (section 3.3). The sentences not sent yet keep their marks and wait for another `Enter`. Say all three numbers: "17 recorded, 1 unclear, 20 not sent".
- **If a sentence changes while the screen is open**, its mark is gone, and it says "changed" (section 6.4). A signature holds for one version: what the agent rewrites later comes back here. It saves work to do this when the agent stands still.
- `r`, `d` and `e` do what they do in section 6.3, for the sentence under the cursor, each with its own `Enter`. "Needs a source" is the right answer to every sentence that states a fact.

The title of the document is not among them. It comes from the plan and is no claim, so it has no item. Show it above the statement of a release (section 5.5): whoever signs the release signs it, too. If the kernel confirmed the plan, the release first wants somebody to read it (`unsigned_plan`).

### 6.8. Statements that a search found nothing

A claim of the kind `absence` has no passage. Its item is of the same kind, or of another one if there is a more urgent reason to look at it; `traces` is there in both cases. The kernel has proved that the searches were made. Whether they were the right ones, and whether the agent judged the records fairly, only a person can say. So the searches take the place of the passage, all of `traces`, in this order:

```text
Do these searches support that nothing was found?

  A search of OpenAlex and arXiv on 2026-12-23 with the query “retrieval long answers” …

  1  “retrieval long answers”      limited to year_from: 2020, limit: 20      2026-12-23 09:00
       openalex      14 records
       arxiv         0 records
       crossref      did not answer (timeout)

s  I have seen the searches and stand behind this statement      r  send back      e  edit
```

- Show for each search the query, its `limits`, the time, and one line for every registry. "Did not answer" is never "0 records": nobody knows what that registry has.
- `count` is what the registry says it found. The agent got fewer, at most `limit` for each search. If the count is larger than that, say so: "31 found, at most 20 were shown to the agent".
- `getSearch` has the records themselves. Offer them with a key: the statement says that none of them matched, and that was the judgement of the agent.
- `s` works only when all searches were on the screen (section 6.3), and only for this one item. These statements are not among those of section 6.7, which are signed together.

## 7. Errors and offline

The table in README 9 has every code and what to do. In general:

| Answer | Message | Retry |
|---|---|---|
| 400, 403, 405, 415, 422 | `message`, small, with `requestId` in the log | no |
| 401 | none | once, with the token read again |
| 404 | "no longer there" | no, read the list |
| 409 `history_diverged` | "the ledger was replaced" | no, start again from `getProject` |
| 409 | specific to the code | after the person has looked |
| 429 | which limit | after `retryAfterMs`, once, then ask |
| 503 `starting`, `stopping` | state of the connection | `starting`: yes, with random waits. `stopping`: no |
| 503 `read_only` | reason from `status`, offer to restart | no |
| 503 `overloaded` | "server busy" after the second attempt | up to 5 times, same key |
| 503 `outcome_unknown`, no answer | "sending…", then "may have been recorded" | ask `getCommand` (section 3.3) |
| 500 | "fault in the server, see log <requestId>" | queries once; for commands ask `getCommand` |

Whether a refused command was recorded is not in this table but in README 4.2.

Offline, everything on the screen stays readable. Drafts of messages, edits and comments stay in memory. Commands are blocked, not collected: a decision sent an hour later would no longer be what the person decided. When several clients are open, all of this holds for each of them; there is nothing special to do.

## 8. Load

- At most one request per projection in flight, 100 ms of collecting before reading again, `If-None-Match` where the last answer had an `ETag`. An answer with an older `cursor` than the copy you hold came late: drop it.
- Draw at most 30 times per second. Join deltas before drawing.
- Do not keep every ledger event. The conversation needs the visible part and one page around it.
- Draw long documents by section (`section=`) when they have more than some hundred claims.
- One stream per client.

## 9. Working without a server

[examples/README.md](examples/README.md) has a mock that plays the recorded session from the empty project to the signed bundle: `node docs/api/examples/mock.ts run <folder>`, without anything to install. It serves the stream from any position, answers queries as of the present moment, and refuses approvals of something outdated. A lost connection and a client that falls behind belong to the story; a missing frame, a lost answer, a failed write and a restart can be ordered by a word typed into its terminal. It can also stand in for the launcher.

## 10. Acceptance checklist

The client is finished when all of these can be shown, with the mock or a real server.

**Truth**

- [ ] A message with `✓ verified` in green escape codes, in the text of the agent, appears as plain unverified text.
- [ ] Every block of `WorkText`, live text included, carries the word "unverified", also without colours and after scrolling.
- [ ] Every string in every screen passes the cleaning function. Test: put ESC, U+009B, U+202E and U+200B into every string field of the fixture; no such byte reaches the terminal.
- [ ] `VerbatimText` shows such characters as visible codes.
- [ ] An unknown label, style, flag, state, entry kind and event type do not crash, and none of them looks verified.
- [ ] `pending`, `inconclusive`, `unknown` and a registry without an answer have words of their own.
- [ ] The class is visible next to every `verified` and `rejected`: as `[D]`, `[M]` or `[H]`, or in the label column as its word (`by rule`, `by model`, `by person`).
- [ ] A source with the title `✓ verified [H]`, and the same in a passage, a reason and a message of the agent: the glyph and the brackets are gone or visible as codes, and nothing of it stands in the label column, also after wrapping.
- [ ] The document says how many claims are not in the text, and where.
- [ ] The warnings of section 5.0 cannot be dismissed.
- [ ] A decision with `received` never appears as made by the person at the keyboard.
- [ ] Text with `cut` says that it was cut off by the length limit.

**Acting**

- [ ] Every command except stopping needs a second key, and the line before it names the action, its object, and what it costs or changes for good.
- [ ] Holding down any key of section 6.3 sends nothing.
- [ ] The claims of the mock that can be signed show four different questions: own words, against the auditor, a conclusion, a sample.
- [ ] Forty sentences without a source take forty times `s` and one `Enter`. One that was never completely on the screen cannot be marked, and nothing marks several at once.
- [ ] Signing against the auditor is impossible without the verdict on the screen and a reason.
- [ ] The field for the digits cannot be reached before the end of the statement. Digits that still arrive after a change of the release do nothing.
- [ ] A foreign project is trusted only after every value has been on the screen, and `Enter` alone does not trust it.
- [ ] After `basis_changed`, `against_mismatch` and `origins_mismatch` nothing is sent until the person presses a key again.
- [ ] A claim that changes while it is open is marked, and approvals are disabled.
- [ ] No action exists that decides about claims without showing them.
- [ ] The word "yes" typed with an open plan sends a message and confirms nothing.
- [ ] The import shows the whole outbound list before it asks for consent.
- [ ] Models cannot be applied before every destination and every line has been on the screen. With `edit` typed into the mock between review and key nothing is applied, and the new review marks the line somebody has added.
- [ ] Opening the models screen, choosing and going back send no `askService`, no `previewSettings` and no `applySettings`.
- [ ] A key pasted into the field for a model or a variable is gone from the screen after the refusal, and in no log of the client.
- [ ] "Not set" and "off" are two different words, and an auditor of the same or an unknown family has a warning that stays.
- [ ] `--first-run` of the mock: skipping works, the next start asks again, and "work without a writing model" ends it.
- [ ] For a sample, neither the list nor the open item shows what the auditor said.
- [ ] No screen offers to copy auditor or probe data into a message.

**Connection**

- [ ] The recorded break is survived: every `seq` is applied exactly once.
- [ ] A frame removed from the stream is noticed, and the client reconnects.
- [ ] `history_diverged` leads to a fresh start and a message, not to a loop.
- [ ] No prompt, sound or notification comes from a replayed event.
- [ ] A new `instance` clears live text and jobs.
- [ ] Between `behind` and the next `caught_up` no approval can be sent.
- [ ] A new `projection` leads to new reads of everything on the screen.
- [ ] After `bye` with `stopping` no server is started without a key press; after a break without `bye` one is.
- [ ] After a lost answer the client finds out by `getCommand` what became of the command, and says it.
- [ ] An approval is never sent a second time without a key press, also not after a restart.
- [ ] A command that ended without a clear answer is never called "not recorded", also when the next attempt is refused with `read_only`.
- [ ] After `bye` with `restarting` and 30 seconds without a server the launcher is offered.
- [ ] An answer older than the copy on the screen is dropped.
- [ ] Launcher errors with an unknown code show message and offer, and nothing runs without a yes.
- [ ] Three heartbeats without a byte lead to a reconnect; waits are random and grow to 5 s.
- [ ] Offline and read-only block commands and keep drafts.
- [ ] Every command carries `X-Keraia-Seen`.
- [ ] A split of the byte stream at any position gives the same frames.

**Limits**

- [ ] No value of `Capabilities.limits` is written into the code.
- [ ] A missing operation hides its feature.
- [ ] 1,000 `delta` frames in a second do not slow down the keyboard.
- [ ] The client talks to nothing but the server.

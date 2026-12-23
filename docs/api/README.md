# Keraia server API

Status: contract version 1.0, preview. No server implements it yet. Written so that a terminal client and the server can be built independently, by people who never talk to each other.

| File | What it settles |
|---|---|
| [openapi.yaml](openapi.yaml) | Every operation, schema and error code. The authority on shapes. |
| [events.md](events.md) | The event stream: frames, order, resuming, every event type. The authority on the stream. |
| This file | Behaviour that a schema cannot express: guarantees, starting, commands, flows, limits, errors. |
| [tui-guide.md](tui-guide.md) | How a terminal client uses the API, screen by screen, with an acceptance checklist. |
| [fields.md](fields.md) | openapi.yaml in short: one line per operation and field. Generated. |
| [examples/](examples/README.md) | A recorded session, and a mock that plays it for a client before a server exists. |
| [server.md](server.md) | What only the author of the server needs: security, speed, the ledger, and why the API is built this way. |

If two files disagree, the one named as authority wins, and the disagreement is a bug to report. "Must" is a requirement. Numbers are marked *measured* or *estimated*; `server.md`, section 2, says how they were found. The examples come from the recorded session; the blocks marked as generated in the source of these files are not edited by hand.

**To build a client**, read `tui-guide.md`, then sections 3, 4 and 6 of this file and `events.md`, and look shapes up in `fields.md`. **To build the server**, read this file, `events.md`, `openapi.yaml` and `server.md`.

## 1. Concepts

**Project.** A folder. One server process serves exactly one project and holds its lock.

**Ledger.** The append-only, hash-chained file of everything that happened. The kernel inside the server is its only writer. All other state is computed from it, so any answer of this API can be computed again.

**Cursor.** A position in the ledger, written `<seq>.<16 hex digits>`. The digits are the start of the hash of the event at that position. They let the server notice a client that followed another history, for example before a restore from a backup.

**Session.** One stretch of conversation with the agent about one document. A document has at most one live session. While a session is `running` it has a `turn`, the stretch of work that `abortTurn` stops.

**Conversation with a colleague.** The person can name a second model, the colleague. Then the agent can ask it for sources, for a second look at a passage, or for evidence against a claim, with the tool `ask_colleague`. Each such conversation is a session of its own beside the live one, with `askedBy`. It can search and read and nothing else. It never becomes the document and is in no list of sessions or branches: the call that opened it leads to it (`ToolRefs.session`). `getSession`, `listSessionItems`, `sendInput`, `abortTurn` and `resumeSession` work on it; it cannot be continued (`invalid_request`), branched (`not_branchable`) or selected (`not_found`). What a colleague says is work text like everything the agent says. **That two models agree is evidence of nothing**: no answer of this API counts agreement, and no client may show it next to a claim.

**Claim.** One sentence of the document with its evidence. The ULID stays the same when the text changes, so a claim is always named together with its `version`.

**Label.** `verified`, `rejected`, `unverified`, `accepted_unverified`, `authorial`, or `pending` while a required check has no result that counts; `missing` names it. A paraphrase stays `pending` until the auditor has seen it. The kernel computes the label. No client ever does.

**Basis.** A hash of everything a label rests on: the version of the claim, the results of its checks, its premises with their versions and labels, the decision in force, and the projection version of the server. An approval sends the basis back, which proves what the person had on the screen.

**Work text.** Whatever the agent says outside the claim channel. It arrives as `WorkText` with `channel: "work"` and `verified: false`. These two fields have no other possible value.

**Queue.** What needs the human, most urgent first.

**Release.** One attempt to turn the current document into a signed text. Its gate lists obligations; when none is left, the human can sign.

**Job.** Work that outlives a request: audits, builds, gates, exports, imports.

## 2. Guarantees

A server that breaks one of these is wrong, whatever else it does. Clients may rely on them without checking.

1. **Durable before visible.** No response, projection, stream frame or log line shows an event before the write that contains it was synced. That includes refusals: neither `error.details` nor `changed: false` tells of something that might still be lost. How far a sync reaches is in `health.ledger.durability` (`server.md`, section 3).
2. **One order.** Every client sees the same events in the same order, with `seq` rising by exactly one. A step larger than one is a gap and means a fault (`events.md`, section 4).
3. **Read your writes.** The response to a command carries a `cursor`. Every read that starts after that response includes the command. Nothing is promised about whether the response or the stream frame arrives first.
4. **A command counts once.** The same `Idempotency-Key` with the same body has one effect, also across lost connections and restarts.
5. **An error says what is known.** `applied` in every error says what became of the command, and never more than the server knows (section 4.2).
6. **Work text never looks verified.** It has its own type. No field of the API can carry the statement that such text is verified.
7. **Only shown content can be approved.** An approval that does not match the present `basis` fails, and nothing is recorded.
8. **The human acts only through commands.** No chat message, no option written by the model, no setting and no timer signs, confirms, accepts or overrides. The one exception is chosen by the human in advance and visible forever: `autoConfirmPlan` is recorded with the kernel as actor and `auto: true`.
9. **Verdicts stay with the human.** Auditor verdicts and probe results appear only in answers marked `x-keraia-exposes`. The server never puts them into anything the agent can read. The agent cannot read `out/` either, because the labels there follow from them.
10. **Private settings stay inside.** Provider addresses, variable names that hold keys, contact addresses and absolute paths of libraries are in no event, no error, no log line and nothing the agent can read. A key is in no answer at all. Two places show the person what they have to judge: the launcher, for settings that nobody has allowed yet (section 3.4), and the operations below `/v1/settings` (section 6.8). These name the host that gets the text and the variable of the key. A full address appears only as a line of a preview.

## 3. Starting and finding the server

### 3.1. The launcher

A client does not start a server by itself and does not guess the socket path. It runs the launcher, `keraia serve --detach`, from the project folder. The launcher starts a server if none runs, waits until it is ready, prints one line of JSON and exits. Exit code 0 goes with `ok: true`, 1 with `ok: false`.

```json
{"ok": true, "instance": "01KD50V1C00000000000000001"}
```

`ok: true` promises that the server with this `instance` serves this folder, that it is `ready` or has become `read_only` since, and that `getHealth` has just answered through the socket named in `server.json` (section 3.2). While the launcher still works, a client can read `server.json` and ask `getHealth` for the progress of the check. A server that was already running is a success, and so is one that another launcher started at the same moment. Its options stay as they are: if it has no port, `--tcp` does not open one, and `server.json` says so.

A wrong option, such as `--allow-origin` with a path, is a mistake of the caller and not of the project. The launcher then prints no line, but a sentence and its usage on the standard error, and ends with exit code 2.

```json
{"ok": false, "error": {
  "code": "ledger_torn",
  "message": "The last write to the ledger was interrupted. Nothing that was confirmed is lost.",
  "details": {"line": 812, "tailBytes": 212},
  "offer": {"run": ["keraia-kernel", "ledger", "recover"], "effect": "Removes the incomplete end and records its length and hash.", "isLauncher": false}
}}
```

**`offer`** is there when a command solves the problem. The client shows `message`, `details`, `effect` and the command, and runs it only after a clear yes: in the project folder, without a shell, exactly as given.

- With `isLauncher: true` the command is the launcher itself with one more option. Its output is again one line of this kind.
- With `isLauncher: false` it is another program. If it ends with exit code 0, run the launcher again. Otherwise show the exit code and what it printed, cleaned like any foreign text, and stay on this screen with the offer.
- Without an offer the client shows what it got, with a key for trying again.

These rules cover all codes, also those a client does not know. `run` contains program names, options, hashes and cursors, never text from the project. A second client that runs the same recovery a moment later succeeds, too: nothing to recover is no error.

| Code | `details` | Meaning | Offer |
|---|---|---|---|
| `locked` | `pid`, `command` | Another command, such as an export by the kernel, holds the project. Both details are missing when the lock does not name its owner; if a person may remove it, the message says how | no; try again |
| `locked_by_other_host` | `pid`, `host`, `startedAt`, `command` | The lock names another computer. A client never removes a lock; the message says how a person can | no |
| `server_unresponsive` | `pid` | A server lives and does not answer | stop it |
| `project_not_trusted` | `settings` | Section 3.4 | trust these settings |
| `ledger_not_accepted` | `origin`, `last` | Section 3.4 | accept this ledger |
| `project_nested` | `root`, `inside` | The folder `root`, which was asked for, belongs to the project `inside`: it lies in `work/`, `out/`, `library/` or `bundles/` there, so it is no project | no |
| `settings_invalid` | `file`, `fields` | keraia.toml or policy.toml is not valid | no |
| `ledger_missing` | | There is no ledger here | no; `keraia init` makes one |
| `ledger_torn` | `line`, `tailBytes` | The last line or the last command is incomplete, usually after a power cut. Nothing that was confirmed is lost | recover |
| `ledger_truncated` | `expected`, `found` | Confirmed events are missing at the end, after a power cut or an incomplete copy. A backup is better than the offer | accept the loss of the events between the two numbers |
| `ledger_head_mismatch` | `head` | `missing` or `damaged`: the file that names the last event is gone, so nothing proves that the ledger is complete. `other_ledger`: it names an event this ledger does not have; restore a backup | accept an unproven end; none for `other_ledger` |
| `ledger_corrupt` | `line` | The chain is broken. Restore a backup | no |
| `ledger_inconsistent` | `seq` | Every line is valid, but an event contradicts earlier ones: a fault of Keraia. Reading, `verify` and export still work | no |
| `ledger_too_new` | `line`, `type` | Written by a newer version. Update Keraia | no |
| `ledger_unreadable` | `path` | The drive reported an error while the ledger was read. This says nothing about the ledger, which may be whole. Copy the folder to another drive, or restore a backup | no; try again |
| `storage_full` | `freeBytes`, `neededBytes` | | no |
| `project_read_only`, `unsupported_volume` | `path` | The folder cannot be written, lies on a network share, or its volume cannot hold locks | no |
| `unsafe_layout` | `entries` | A protected folder or file is a link, or has a second name | no |
| `unsafe_runtime_dir`, `socket_path_occupied` | `path` | The place for the socket is open to others, or something else is there | no |
| `no_socket_location` | | No folder can hold the socket | no |
| `port_in_use` | `port` | Only with `--tcp` | no |
| `running_as_root` | | The server refuses to run as root | no |
| `stopping` | | Somebody stopped the server before it was ready | no; try again |
| `internal` | | A fault of Keraia. If the server came far enough to open its log, the log has the entry | no; try again |

`line` counts from 0, so it equals the `seq` of the event that stands there or should. The offers for a ledger are `keraia-kernel ledger recover` without an option for `ledger_torn`, with `--accept-lost-events` for `ledger_truncated` and with `--accept-unproven-end` for `ledger_head_mismatch`. A client takes the command from the line all the same.

`keraia stop` ends the server. `keraia serve --detach --restart` ends it in good order and starts a new one; the streams get `bye` with `restarting`. A client offers this when the server is `read_only`, or when a warning or an error says that the server is older than the settings. It never does so without a key press.

### 3.2. Finding it, and what to check

A running server writes `.keraia/run/server.json` and removes it when it stops:

```json
{
  "pid": 4242,
  "instance": "01KD50V1C00000000000000001",
  "endpoints": [{"transport": "unix", "path": "/Users/researcher/example-review/.keraia/run/server.sock"}]
}
```

The version of the server is in `getHealth`. With `--tcp` a second endpoint appears: `{"transport": "tcp", "url": "http://127.0.0.1:4817", "tokenFile": "/Users/researcher/example-review/.keraia/run/token"}`.

**Where the socket lies.** `.keraia/run/server.sock`, unless that absolute path is longer than 103 bytes or the volume cannot hold sockets. Then the server uses a private folder below `$XDG_RUNTIME_DIR` or, on macOS, below the folder that `getconf DARWIN_USER_TEMP_DIR` prints. It does not use `$TMPDIR`, which anybody may have set to anything. `curl` and Python fail from 104 bytes on, while Bun and Node connect up to 255 (*measured*), so a client tested only with Bun would not notice. This is why clients take the path from the file.

**Before trusting it.** The folder has mode 0700; the socket, `server.json` and the token have 0600. The client checks that the folder of the socket belongs to the user and is closed to others, calls `getHealth`, and compares `project.root` with the canonical path of its own project. The ID of the project is not enough: a copied folder has the same.

### 3.3. While starting

The server takes the lock, opens the socket, and only then checks the ledger. Until the check ends, `getHealth` answers with `status.state: "starting"` and progress, and every other operation answers `503 starting`. A path that does not exist is `404` and a method it does not have is `405` at any time. Every line is checked at every start, which takes about 1.6 s of processor time per 100,000 events (*measured*) and up to half a minute at a million. On a busy machine it is longer. A client without progress would call that a hang. If the check fails, the server removes the socket and exits, and the launcher reports the reason.

### 3.4. A project from somewhere else

A folder can come from somebody else. Its keraia.toml could send an API key to a foreign address, and its ledger can hold decisions that nobody at this machine has made. The launcher therefore asks before anything in the folder is changed and before anything is sent. Both answers are kept outside the project, for this folder.

**The settings.** `project_not_trusted` lists every setting that reaches beyond the folder: the providers with their addresses and the variables that hold keys, web search, library folders elsewhere, Zotero, and registries that a new project does not ask.

The person is asked once. After that the question comes only when a setting reaches further than what was allowed, or protects less. So the list can also have a protection that somebody has loosened since: the confirmation of queries turned off, a tool switched on, a registry added. A change to the stricter side asks nothing. Whenever it asks, the list is complete: it has everything that reaches beyond the folder, also what was allowed before.

```json
{"ok": false, "error": {
  "code": "project_not_trusted",
  "message": "This folder has settings that reach beyond it, and nobody has allowed them on this machine.",
  "details": {"settings": [
    {"name": "models.main.provider", "value": "openai-chat"},
    {"name": "models.main.base_url", "value": "https://models.example.net/v1"},
    {"name": "models.main.api_key_env", "value": "MAIN_API_KEY"},
    {"name": "sources.library", "value": ["/Users/researcher/papers"], "was": ["library/"]}
  ]},
  "offer": {
    "run": ["keraia", "serve", "--detach", "--trust", "sha256:5f7ab5b1dc2ae0a1f0b0ed6c1a5a4c3f0c8f0f4a1b2c3d4e5f60718293a4b5c6"],
    "effect": "Allows exactly these settings for this folder, on this machine.",
    "isLauncher": true
  }
}}
```

`value` is what Keraia will use, complete: what stands in keraia.toml or, where the file leaves it out, the address and the variable that the provider or the service stands for. `was` is what the person allowed before, if that was something else. A setting that is new since then has none. So the same file can be asked about again when an update of Keraia changes the address behind a service. The client shows every name with its value before it asks: a yes to names alone is a yes to something unseen. The values were written by somebody else, so they are cleaned like foreign text (section 4.5). The hash in the offer covers the names and the values. If the file changes after it was shown, the launcher does not start the server; it answers `project_not_trusted` again with the new values and another hash. What a person has applied with `applySettings` counts as allowed on this machine, and the launcher does not ask about it again.

**The ledger.** Keraia remembers the last position of each ledger. `ledger_not_accepted` has one of these in `origin`, and the present last event in `last`:

| `origin` | What happened | After the person accepts it |
|---|---|---|
| `elsewhere` | This machine has never opened the ledger | Everything up to here counts as received |
| `rewritten` | It has other events than when it was last open here | Everything up to here counts as received |
| `restored` | It ends earlier than when it was last open here, as after restoring a backup | Clients that followed the longer ledger get `history_diverged` |

A ledger that is somewhat longer than remembered is normal after a crash and is not asked about.

**Received** acts are real events with a valid chain, but nothing proves who did them, and the user name in them may even be the same. `Project.received` says up to where that goes. Decisions, plan confirmations, signatures and messages from that part carry `received: true`. A client marks them and never shows them as acts of the person at the keyboard. Messages the agent had not read are shown and never delivered. Whoever wants to say the same sends it as a message of their own.

## 4. Conventions

### 4.1. Requests

- HTTP/1.1, JSON in UTF-8, field names in camelCase. Paths start with `/v1`.
- `X-Keraia-Client: <name>/<version>` is required on **every** request, also on GET, on both transports. A web page cannot send it without a preflight, and preflights are refused unless the origin was allowed at the start (`server.md`, section 1.3).
- `Host` is `localhost` on the socket.
- Request objects are closed. An unknown field is `400 invalid_request`, so a misspelt option cannot be ignored silently.
- Every command has a JSON body and `Content-Type: application/json`. `{}` when there is nothing to say.
- Integers only. Probabilities, scores and prices are decimal strings.
- IDs in requests are ULIDs, slugs, source IDs or hashes. Handles such as `c:7k2mf` are for display. A source ID in a path is percent-encoded once.

### 4.2. Commands

A command is a POST or PATCH. A query is a GET and records nothing. Every command carries three things besides its body:

| Header | Meaning |
|---|---|
| `Idempotency-Key` | One key for one intention of the user, made before the first attempt |
| `X-Keraia-Seen` | Cursor of the last event the client has applied, or of its newest snapshot |
| `Content-Type` | `application/json` |

The server handles a command in this order: admission (host, origin, token, path and method, client header, free slots, whether it is ready), headers and body, the key, `X-Keraia-Seen`, the shape of the body and the preconditions, write and sync, answer. The answer has at least:

<!-- generated: response body inputReplayed -->
```json
{"changed": true, "cursor": "5.2cf5699ee3f58628", "input": "01MAH224AN79ZJ5KSD4VR02HBS", "blockedBy": null}
```
<!-- end of generated -->

- `changed: false` means the requested state already held. That is a success.
- 201 is for a new session, 202 for work that goes on after the answer (a message for the agent, a job). Both mean that the command itself is durable.
- Everything in the answer is as of its `cursor`. It proves that the command was recorded and no more: what is true now, only the stream and the next read say.

**`X-Keraia-Seen`** keeps a decision from reaching a ledger the person has never seen, for example one restored from a backup while the client was waiting. If the ledger does not have that position, the answer is `409 history_diverged`. A client that is merely behind has no problem; the preconditions of section 4.3 look after that.

**The key.**

| Situation | Answer |
|---|---|
| Known key, same method, path and body | The answer again, with `Idempotency-Replayed: true` |
| Known key, anything else differs; or `getCommand` has called the key `not_recorded` | `422 idempotency_key_reused` |
| The first request still runs after 5 s | `409 command_in_progress` |
| The first request was refused | The key was not used up; the command is examined again |

The server does not store answers. A repeated answer has the IDs, `changed` and `cursor` of the first one. Everything else in it is filled in as it is now, so a client uses only these three and reads the rest again. After a restart there is one exception: if the start of a job was not recorded (see "Keys of jobs" below), its `cursor` is that of the last event the job has recorded under the key, so it is later than in the first answer. Reads include it all the same. The body counts by its meaning: other spacing or another order of fields makes no difference.

A key is remembered as long as the ledger exists, because it is recorded with the events of the command. A script can therefore repeat a command days later without doing it twice. An answer with `changed: false` records nothing and may be repeated for ever.

**What became of a command.** This table is the only place that settles it, for every code. `applied` in the error carries the second column, so a program reads the field and not the code.

| Answer | `applied` | What became of the command | What the client does |
|---|---|---|---|
| 2xx | | Recorded. With `changed: false` it already held, and nothing was written | Done. Drop the key |
| `invalid_request`, `invalid_cursor`, `idempotency_key_invalid`, `not_found`, `method_not_allowed`, `history_diverged`, `version_conflict`, `decision_conflict`, `claim_not_active`, `plan_superseded`, `plan_already_confirmed`, `slug_taken`, `session_active`, `session_ended`, `session_busy`, `settings_changed`, `already_answered`, `branch_changed`, `content_changed`, `workspace_busy`, `output_modified`, `output_blocked`, `nothing_submitted`, `release_not_ready`, `release_stale`, `release_already_signed`, `consent_changed`, `job_conflict`, `payload_too_large`, `unsupported_media_type`, `claim_checks_failed`, `decision_not_allowed`, `single_decision_required`, `not_branchable`, `not_configured`, `settings_invalid`, `path_refused`, `too_many_jobs`, `input_queue_full`, `not_implemented` | `no` | **Not recorded, by no attempt with this key.** The server has looked the key up, or no request of this form can ever be recorded | Say so and show why (section 9). The next key press is a new intention with a new key |
| `overloaded`, `starting` | `not_by_this_attempt` | This attempt did nothing. The server has not looked at the key | Wait `retryAfterMs` and a random part of it, send the same again, five times at most |
| `read_only`, `stopping`, `token_required`, `bad_host`, `origin_refused`, `client_header_required`, `idempotency_key_reused` | `not_by_this_attempt` | This attempt did nothing. About earlier ones the answer says nothing | Do not repeat it as it is. Section 9 says what is wrong |
| `command_in_progress` | `unknown` | An earlier attempt with this key is still being carried out | Wait `retryAfterMs`, send the same again, five times at most |
| `outcome_unknown` | `unknown` | A write failed. It may be in the file or not, and this server cannot find out | Ask `getCommand` when `hello.instance` has changed |
| `internal` | `unknown` | A fault in the server, at an unknown point | Ask `getCommand` |
| No answer: the connection ended, or 20 s have passed | | Anything | Ask `getCommand` as soon as there is a connection |
| `blob_not_served`, `blob_missing`, `blob_corrupt`, `range_not_satisfiable`, `too_many_streams` | `no` | Answers to queries only | Section 9 |

An answer without a readable error, or with a code the client does not know and without `applied`, counts as no answer. The one exception is a 413: the runtime may send it without a body, and it means `payload_too_large`.

**When a client may say "not recorded".** It keeps one mark for each key, `maybe`. Every attempt without an answer sets it, and every answer with `applied: "unknown"`. Three things clear it: a 2xx, `applied: "no"`, and an answer of `getCommand` other than `unknown`. While the mark is set, the client says "may have been recorded", whatever the last attempt was answered. Only without it may a refusal be called "not recorded". So `read_only` after a lost answer settles nothing, although this attempt was refused.

**Asking.** `getCommand` takes the key and records nothing (example in section 6.5).

| `state` | Meaning | What the client does |
|---|---|---|
| `recorded` | The command is in the ledger, at `cursor` | Say so, and read what is on the screen again. For the IDs of the first answer send the same request once more |
| `not_recorded` | It is not, and it never will be: if the lost request still arrives, it is refused with `idempotency_key_reused`. Commands that never record anything, such as `verifyBundle` and `checkBibliography`, are always answered like this | Say so, keep the text. The next key press makes a new key |
| `unknown` | The request is still being carried out, or its job runs and has not recorded anything yet, or the server is `read_only` and does not know the key | Ask again after a second, or after the restart if the server is `read_only` |

For commands that are no approvals a client may also send the same request with the same key instead of asking. Both ways lead to one effect. **An approval is never sent a second time without a key press.** After a restart the lost request may be the first one the server sees, and the client would then sign by itself, minutes later. So for the operations marked as approvals in section 5 the client asks `getCommand`, and shows the person what it learned.

**Keys of jobs.** An audit and a release gate record their start, with the key, before the first call that costs money. Repeating the key returns that job, after a crash as `interrupted`, and starts nothing. Builds, exports and imports cost nothing, so the ledger does not note their start, and neither that of checks of a bundle or a bibliography. After a crash such a job is not remembered: its ID is `404 not_found`, and the same key starts it again, unless its result is already in the ledger. Then the answer to the key is a job that has `succeeded`.

### 4.3. Preconditions

A command names what the person was looking at, and fails when that has changed.

| Command | Precondition | Fails with |
|---|---|---|
| `recordDecisions`, approvals | `version` and `basis`; for a `sign` against the auditor also `against` | `decision_conflict` |
| `recordDecisions`, refusals | `version` | `decision_conflict` |
| `signRelease` | `documentHash` and `basis` | `release_stale` |
| `editClaim` | `version` | `version_conflict` |
| `confirmPlan` | the ID of that plan version | `plan_superseded` |
| `createSession` | `continues` | `session_active`, `branch_changed` |
| `abortTurn` | `turn` | `changed: false` |
| `selectBranch` | `expected` | `branch_changed` |
| `restoreWorkspaceFile` | `expected` | `content_changed` |
| `importLibrary` | `consent` | `consent_changed` |
| `previewSettings` | `revision` | `content_changed` |
| `applySettings` | `revision` and `consent` | `content_changed`, `consent_changed` |

Approvals (`sign`, `accept_unverified`, `override`, `acknowledge` and the signature under a release) need the basis because they say yes to content. Refusals (`reject`, `retract`, `request_revision`) need only the version: a new verdict does not make a rejection wrong.

The basis covers check results, not the IDs of check events. When a gate asks a registry again and gets the same answer, open screens stay valid.

### 4.4. Reading

- Every projection carries `cursor`, the position it reflects. A page and its `cursor` are taken from one state. An answer with an older cursor than the copy the client holds arrived late: drop it. Jobs have no cursor but a `revision`, which rises with every change and is used the same way.
- Lists return `items` and `nextPage`. The page token holds the sort key of the last item, so items that appear meanwhile neither repeat nor hide others. Default 100 items, at most 500.
- `ETag` covers everything an answer depends on: the ledger, the projection version, and for a document also the files in `out/` and the age of a gate. Eight operations send one: `listDocuments`, `getDocument`, `renderDocument`, `listClaims`, `getClaim`, `listSources`, `getSource`, `listQueue`. Send `If-None-Match` to these and to no other. The server answers 304 while nothing of this has changed. Fragments and blobs never change: `Cache-Control: private, max-age=31536000, immutable`. Everything else is `no-store`.
- **A stored text that is missing or damaged.** `getBlob`, `getFragment` and `listSessionItems` say `blob_missing` or `blob_corrupt`. All other answers go on without it: in its place stands `(the stored text is missing or damaged)`, and in the stream a single U+FFFD. A claim that rests on such a passage never stays `verified`: its check `D-ANCHOR` becomes `inconclusive` with the reason `text_unavailable`, until the right bytes are back.
- Response objects and enumerations are open. Ignore unknown fields. Treat an unknown value as the weakest one: an unknown label as `unverified`, an unknown state as not finished.
- `projection` in `Health` and in `hello` stands for the rules by which this server computes labels, checks and the render model. An update can change a label while the ledger stays the same. If the value differs from the one the client knew, all projections it holds are void. The cursor is still good.

### 4.5. Text

Three kinds, marked `x-keraia-text` in the schema:

| Type | What the server did | What the client must do |
|---|---|---|
| `DisplayText` | Replaced forbidden code points, status glyphs and the brackets of look-alike labels by U+FFFD, one for one | Clean it again before printing |
| `VerbatimText` | Nothing. Exact passages, quotations, claim lines | Make control and direction characters visible before printing |
| `WorkText` | As `DisplayText`, with the marks of the linter | As `DisplayText`, always in the unverified style |

`x-keraia-origin` says who wrote a text: `model`, `source`, `registry`, `human`, `kernel` or `mixed`. Offsets count Unicode code points, never bytes or UTF-16 units. No field says that something was replaced; the U+FFFD in the text does.

**What is replaced**, as in `Capabilities.text.replaced`: control characters except line feed and tab (U+0000 to U+0008, U+000B to U+001F, U+007F to U+009F); line and paragraph separators (U+2028, U+2029); direction controls (U+061C, U+200E, U+200F, U+202A to U+202E, U+2066 to U+2069); invisible fillers (U+034F, U+115F, U+1160, U+17B4, U+17B5, U+180E, U+200B, U+2060, U+3164, U+FEFF, U+FFA0, U+FFF9 to U+FFFB, U+E0000 to U+E007F).

**Look-alikes of a label.** A title can read "✓ verified [H]", and a person at the end of a long day believes it. So two more things are replaced in every `DisplayText`, whoever wrote it, also in titles, names, reasons and messages of the agent:

1. The glyphs in `Capabilities.text.statusGlyphs`.
2. The brackets of a class after a status word: one of `Capabilities.text.statusWords`, in upper or lower case, then any number of spaces or none, then `[D]`, `[M]` or `[H]`. Both brackets are replaced, the words stay.

Only segments of the styles `kernel_mark` and `status` keep them, because the kernel writes these. In `VerbatimText` nothing is replaced, because it is evidence; there the client shows the same characters as visible code points. No rule on characters catches every imitation, such as one in letters of another alphabet. So a client also prints labels in a place of their own, where no foreign text ever stands (`tui-guide.md`, section 4.3).

**What is kept**, although it cannot be seen: the soft hyphen U+00AD, the joiners U+200C and U+200D, variation selectors, and the operators U+2061 to U+2064, which formulas contain. A passage gets the flag `hidden_text` for direction controls, for U+E0000 to U+E007F and for text its page had hidden, not for the other characters named here. A claim has the flag as soon as one of its passages has it, also if the words it uses are others: the person compares it with the whole passage.

### 4.6. Which result counts

Checks are repeated, and the ledger keeps every result. One of them counts for the label. The server picks it, a status vector shows only this one, and `others` says how many more there are. `getClaim` lists all of them under `versions`, with `counts`.

- **Rules on the text** (binding checks, flags): the result for the present claim, glossary and policy. When one of these changes, the old result stops counting and the claim is `pending` until the check has run again.
- **Checks of sources:** the last one. A recorded retraction is the exception: it stays in force until a registry reports that it was reversed, or a person overrides it. A registry that suddenly finds nothing does not undo it.
- **Checker and auditor:** the first verdict of one verifier on one version. A later one counts only if the earlier failed for a technical reason, such as a timeout. Nobody can ask until the answer pleases.

**`blob` and `sha256`.** A field named `sha256` is the hash of a content and can be compared with a file. A field named `blob` is only the name of stored bytes for `getBlob`. For messages, output and files of the agent the two differ, because a random prefix keeps short private texts from being guessed by their hash. `getBlob` returns the content without that prefix.

## 5. Operations

Phase 1 is what the first server version must implement. Phase 2 may follow; until then such an operation answers `501 not_implemented` and is missing from `Capabilities.operations`.

"Acts as human" marks commands that count as the will of the person; no automation may send them on its own. Decisions, plans, messages and signatures are recorded with the human as actor. Work that follows from a command, such as an audit or a build, is recorded with the kernel or a model as actor. **Bold** marks approvals: they need a deliberate key press for exactly what is on the screen.

<!-- generated: operations -->
**System**

| Operation | | Phase | What it does | Acts as human | Ledger events |
|---|---|---|---|---|---|
| `getHealth` | `GET /v1/health` | 1 | Is the server there, and is it mine |  |  |
| `getCapabilities` | `GET /v1/capabilities` | 1 | What this server implements, and its limits |  |  |
| `getProject` | `GET /v1/project` | 1 | Starting snapshot of the project |  |  |
| `getCommand` | `GET /v1/commands/{key}` | 1 | What became of a command whose answer was lost |  |  |

**Settings**

| Operation | | Phase | What it does | Acts as human | Ledger events |
|---|---|---|---|---|---|
| `getSettings` | `GET /v1/settings` | 1 | Which model does what, and whether setup is needed |  |  |
| `listServices` | `GET /v1/settings/services` | 1 | What can be chosen on this computer |  |  |
| `askService` | `POST /v1/settings/services/{service}/ask` | 1 | Ask one service whether it is ready and which models it has | yes | none |
| `previewSettings` | `POST /v1/settings/preview` | 1 | What a choice of models would change, before anything changes |  | none |
| `applySettings` | `POST /v1/settings/apply` | 1 | Apply a previewed choice, and consent to what it sends | **yes** | `human.decided` (`config.recorded`) |

**Events**

| Operation | | Phase | What it does | Acts as human | Ledger events |
|---|---|---|---|---|---|
| `streamEvents` | `GET /v1/events` | 1 | Follow the ledger and live activity |  |  |
| `listLedgerEvents` | `GET /v1/ledger/events` | 2 | Read ledger lines as recorded |  |  |

**Sessions**

| Operation | | Phase | What it does | Acts as human | Ledger events |
|---|---|---|---|---|---|
| `listSessions` | `GET /v1/sessions` | 1 | List sessions, newest first |  |  |
| `createSession` | `POST /v1/sessions` | 1 | Start or continue work on a document | yes | `session.started`, `context.epoch_started` (`session.ended`, `config.recorded`, `policy.recorded`, `workspace.observed`) |
| `getSession` | `GET /v1/sessions/{session}` | 1 | State of a session, the open question and live text |  |  |
| `listSessionItems` | `GET /v1/sessions/{session}/items` | 1 | The conversation and tool activity |  |  |
| `sendInput` | `POST /v1/sessions/{session}/input` | 1 | Say something to the agent | yes | `input.received` (`handle.issued`, `session.resumed`) |
| `abortTurn` | `POST /v1/sessions/{session}/abort` | 1 | Stop the current turn | yes | (`model.responded`, `tool.failed`, `tool.denied`, `exec.completed`, `session.paused`) |
| `resumeSession` | `POST /v1/sessions/{session}/resume` | 1 | Go on after a pause without saying anything | yes | (`session.resumed`) |
| `branchSession` | `POST /v1/sessions/{session}/branch` | 2 | Start again from an earlier point | yes | `session.branched`, `session.started`, `context.epoch_started` (`config.recorded`, `policy.recorded`) |
| `decideQuery` | `POST /v1/sessions/{session}/queries/{invocation}` | 1 | Send or refuse a waiting web search query | yes | `session.resumed` (`tool.denied`, `search.performed`) |
| `answerEscalation` | `POST /v1/escalations/{escalation}/answer` | 1 | Answer the agent's question | yes | `escalation.answered`, `input.received` (`session.resumed`) |
| `getPlan` | `GET /v1/plans/{plan}` | 1 | One version of a plan |  |  |
| `confirmPlan` | `POST /v1/plans/{plan}/confirm` | 1 | Confirm a plan, with or without edits | **yes** | `plan.confirmed`, `input.received` (`plan.recorded`, `document.created`, `human.decided`, `context.epoch_started`, `session.resumed`) |

**Documents**

| Operation | | Phase | What it does | Acts as human | Ledger events |
|---|---|---|---|---|---|
| `listDocuments` | `GET /v1/documents` | 1 | List documents |  |  |
| `getDocument` | `GET /v1/documents/{document}` | 1 | Structure, labels, audit and output state of a document |  |  |
| `renderDocument` | `GET /v1/documents/{document}/render` | 1 | The document as styled segments |  |  |
| `selectBranch` | `POST /v1/documents/{document}/branch` | 2 | Make another branch the document | yes | (`document.branch_selected`) |
| `startAudit` | `POST /v1/documents/{document}/audit` | 1 | Audit paraphrases and quotations without a verdict that counts | yes | `audit.started` → `model.requested`, `model.responded`, `check.recorded`, `probe.recorded`, `audit.completed`, `queue.item_created` |
| `startBuild` | `POST /v1/documents/{document}/build` | 1 | Write a draft to `out/` | yes | → `check.recorded`, `bibkey.assigned`, `document.built` |

**Claims**

| Operation | | Phase | What it does | Acts as human | Ledger events |
|---|---|---|---|---|---|
| `listClaims` | `GET /v1/claims` | 1 | List claims by document, label or source |  |  |
| `getClaim` | `GET /v1/claims/{claim}` | 1 | A claim with evidence, status vector and history |  |  |
| `editClaim` | `PATCH /v1/claims/{claim}` | 2 | Replace the text of a claim | yes | `claim.revised`, `check.recorded` (`queue.item_created`) |

**Sources**

| Operation | | Phase | What it does | Acts as human | Ledger events |
|---|---|---|---|---|---|
| `getFragment` | `GET /v1/fragments/{fragment}` | 1 | The passage behind a claim, with its surroundings |  |  |
| `listSources` | `GET /v1/sources` | 1 | Sources with identity, access and retraction status |  |  |
| `getSource` | `GET /v1/sources/{source}` | 1 | One source with its snapshots and checks |  |  |
| `listSearches` | `GET /v1/searches` | 2 | Search log |  |  |
| `getSearch` | `GET /v1/searches/{trace}` | 1 | One search with its results |  |  |
| `getBlob` | `GET /v1/blobs/{sha256}` | 1 | Stored bytes by hash |  |  |
| `importLibrary` | `POST /v1/library/import` | 2 | Import PDFs from the library folder or Zotero | yes | (`human.decided`) → `check.recorded`, `source.registered`, `source.merged`, `snapshot.stored`, `snapshot.extracted`, `fragments.segmented` |
| `addWebUrls` | `POST /v1/web/urls` | 2 | Give the agent web pages to read | yes | (`handle.issued`, `input.received`) |

**Review**

| Operation | | Phase | What it does | Acts as human | Ledger events |
|---|---|---|---|---|---|
| `changeGlossary` | `POST /v1/glossary` | 2 | Add or remove terms that may contain digits | yes | `glossary.updated` |
| `listQueue` | `GET /v1/queue` | 1 | What needs the human, most urgent first |  |  |
| `recordDecisions` | `POST /v1/human/decisions` | 1 | Decide on claims or acknowledge an obligation | **yes** | `human.decided` (`claim.retracted`, `input.received`, `session.resumed`, `queue.item_created`) |

**Release**

| Operation | | Phase | What it does | Acts as human | Ledger events |
|---|---|---|---|---|---|
| `startRelease` | `POST /v1/releases` | 1 | Run the release gate | yes | `release.started` → `audit.started`, `model.requested`, `model.responded`, `check.recorded`, `probe.recorded`, `audit.completed`, `release.sampled`, `bibkey.assigned`, `document.built`, `release.gated`, `queue.item_created` |
| `getRelease` | `GET /v1/releases/{release}` | 1 | Obligations, statement and report of a release |  |  |
| `signRelease` | `POST /v1/releases/{release}/sign` | 1 | Sign | **yes** | `release.signed` → `bundle.exported` |
| `exportBundle` | `POST /v1/bundles` | 1 | Export a bundle | yes | → `document.built`, `bundle.exported` |
| `verifyBundle` | `POST /v1/bundles/verify` | 2 | Check a bundle again |  | none |
| `checkBibliography` | `POST /v1/bibliographies/check` | 2 | Check a .bib or .tex file |  | none |

**Jobs**

| Operation | | Phase | What it does | Acts as human | Ledger events |
|---|---|---|---|---|---|
| `listJobs` | `GET /v1/jobs` | 1 | Running and recent jobs |  |  |
| `getJob` | `GET /v1/jobs/{job}` | 1 | A job with its result |  |  |
| `cancelJob` | `POST /v1/jobs/{job}/cancel` | 1 | Ask a job to stop |  | → `audit.completed` |

**Workspace**

| Operation | | Phase | What it does | Acts as human | Ledger events |
|---|---|---|---|---|---|
| `getWorkspace` | `GET /v1/workspace` | 2 | Files under `work/` |  |  |
| `getWorkspaceHistory` | `GET /v1/workspace/history` | 2 | Versions of one file |  |  |
| `restoreWorkspaceFile` | `POST /v1/workspace/restore` | 2 | Bring back an earlier version of a file | yes | (`workspace.written`) |
| `listShellRuns` | `GET /v1/workspace/runs` | 2 | Shell commands with exit code and output |  |  |
<!-- end of generated -->

Answers with auditor verdicts or results of probes, for the person only:

<!-- generated: answers with verdicts -->
`streamEvents`, `listLedgerEvents`, `getDocument`, `renderDocument`, `listClaims`, `getClaim`, `listQueue`, `getRelease`, `getJob`.
<!-- end of generated -->

Events in the last column are recorded always, or depending on the state (in parentheses), or later by the job (after the arrow).

## 6. Flows

The exchanges are taken from [examples/](examples/README.md) and shortened. Fields are left out without a mark; the recorded files are complete. Common headers are omitted.

### 6.1. From the first run to a signed release

**Connect.** Run the launcher, then:

<!-- generated: exchange health | status.state, version, api, instance, project, ledger -->
```http
GET /v1/health

HTTP/1.1 200

{
  "status": {"state": "ready"},
  "version": "0.1.0",
  "api": {"major": 1, "minor": 0, "stability": "preview"},
  "instance": "01MAH21YM053H7K33Q3SN5G9PS",
  "project": {
    "project": "01MAH21YM0CXA6HMNSRCPSAD66",
    "name": "example-review",
    "root": "/Users/researcher/example-review"
  },
  "ledger": {"events": 3, "bytes": 2299, "format": "keraia/ledger@1", "durability": "os"}
}
```
<!-- end of generated -->

Read `getCapabilities` once per `instance` and `getProject` for the frame of the screen. Then open the stream with the `cursor` of the project. Nothing can be lost between the two, because the stream starts exactly where the snapshot ends.

<!-- generated: exchange project | name, cursor, documents, sessions, queue -->
```http
GET /v1/project

HTTP/1.1 200

{
  "name": "example-review",
  "cursor": "2.3bdfd07989a9299e",
  "documents": 0,
  "sessions": [],
  "queue": {"open": 0, "urgent": 0}
}
```
<!-- end of generated -->

**Start a session.** The slug is reserved now; the document exists after its first plan is confirmed.

<!-- generated: exchange createSession | changed, cursor, session.session, session.document, session.state -->
```http
POST /v1/sessions
Idempotency-Key: 01MAH2248VVKV8FQXF8CK8E75C
X-Keraia-Seen: 2.3bdfd07989a9299e

{"document": "retrieval-grounding"}

HTTP/1.1 201

{
  "changed": true,
  "cursor": "4.ea038b1cfa3192e3",
  "session": {"session": "01MAH2248V0RDRM8501A2Y1VYR", "document": "retrieval-grounding", "state": "idle"}
}
```
<!-- end of generated -->

**Ask.** The answer says that the message is recorded, not that the agent has read it.

<!-- generated: exchange input -->
```http
POST /v1/sessions/01MAH2248V0RDRM8501A2Y1VYR/input
Idempotency-Key: 01MAH224AJZSDST01EWBMQ3750
X-Keraia-Seen: 4.ea038b1cfa3192e3

{"text": "How does retrieval grounding affect unsupported statements in question answering?", "mode": "queue"}

HTTP/1.1 202

{"changed": true, "cursor": "5.2cf5699ee3f58628", "input": "01MAH224AN79ZJ5KSD4VR02HBS", "blockedBy": null}
```
<!-- end of generated -->

The stream shows a `session` frame with `state: "running"`, then `delta` frames, then the events `plan.recorded` and `session.paused`.

**Confirm the plan.** Whatever blocks a session is in `awaiting`:

<!-- generated: exchange sessionAwaitingPlan | state, pausedFor, awaiting, steps -->
```http
GET /v1/sessions/01MAH2248V0RDRM8501A2Y1VYR

HTTP/1.1 200

{
  "state": "paused",
  "pausedFor": "plan_confirmation",
  "awaiting": {"kind": "plan", "plan": "01MAH224WXNSW2N97RQ4C26Q59"},
  "steps": {"used": 1, "limit": 200}
}
```
<!-- end of generated -->

Show the plan (`getPlan`) with its fields open for editing. `{}` confirms it as it is. Here the human narrows the years:

<!-- generated: exchange confirmPlan | changed, cursor, plan.plan, plan.version, plan.state, plan.scope, plan.proposedBy -->
```http
POST /v1/plans/01MAH224WXNSW2N97RQ4C26Q59/confirm
Idempotency-Key: 01MAH22DS90VEDSZQMMTMCQMTP
X-Keraia-Seen: 12.84929b7349cef8b8

{
  "scope": {"registries": ["openalex", "crossref"], "yearFrom": 2022, "include": ["question answering"], "exclude": []}
}

HTTP/1.1 200

{
  "changed": true,
  "cursor": "18.b5886da4635d3264",
  "plan": {
    "plan": "01MAH22DS9PA3W9J5ZHXDGX52F",
    "version": 2,
    "state": "confirmed",
    "scope": {
      "registries": ["openalex", "crossref"],
      "yearFrom": 2022,
      "include": ["question answering"],
      "exclude": []
    },
    "proposedBy": {"kind": "human", "username": "researcher"}
  }
}
```
<!-- end of generated -->

The edited plan is a new version by the human with a new ID. To decline, tell the agent what to change with `sendInput`. While a plan waits, a message is delivered at once, and `blockedBy` is null:

<!-- generated: exchange declinePlan -->
```http
POST /v1/sessions/01MAH2248V0RDRM8501A2Y1VYR/input
Idempotency-Key: 01MAH26Q8GGZ9QJTDDADA320CB
X-Keraia-Seen: 182.5e7346805bc3e3f7

{"text": "Two sections, please: one on long answers.", "mode": "queue"}

HTTP/1.1 202

{"changed": true, "cursor": "193.08264bcebfa04ca4", "input": "01MAH26Q78WPDW66F3FBX2Y82E", "blockedBy": null}
```
<!-- end of generated -->

The agent then proposes a new version. Until it does, the old one can still be confirmed; afterwards that answers `plan_superseded`. A message confirms nothing, whatever it says.

**Watch.** The agent searches, reads and writes. Each step is a `tool.called` and a `tool.completed`; what it produced is in `refs`. New claims appear with `affected`. Nobody needs to poll.

**Review.** After `submit` the auditor runs as a job. What it rejects lands in the queue, and what no model may approve: conclusions, and every sentence or section title without a source:

<!-- generated: exchange queue | total, counts -->
```http
GET /v1/queue?document=retrieval-grounding

HTTP/1.1 200

{"total": 3, "counts": [{"kind": "authorial", "count": 2}, {"kind": "auditor_rejected", "count": 1}]}
```
<!-- end of generated -->

Each item has the claim, its status vector and `allowedActions`. The passage behind it comes from `getFragment`. A sentence without a source (`authorial`, with a number `authorial_digits`) has none: nothing but the person stands behind it, so each needs a signature before a release. The item has all that such a decision repeats, and `tui-guide.md`, section 6.7, makes many of them quick. A statement that a search found nothing (`absence`) has no passage either. It is `verified` when the kernel has the searches, but only a person can say whether they were the right ones, so it needs a signature as well. Its item has the searches in `traces`: query, limits, time, the number of records of each registry, and the registries that did not answer. A rejected claim is left out of the text; `omitted` in `renderDocument` says which and where, so that the document can say that something is missing. The human sends the claim back:

<!-- generated: exchange requestRevision -->
```http
POST /v1/human/decisions
Idempotency-Key: 01MAH23JS2RQG65RKS72GMJW7C
X-Keraia-Seen: 122.4e87aef1d34bbc08

{
  "decisions": [
    {
      "decision": "request_revision",
      "claim": "01MAH22NJRND97N5YYNHMFCWVD",
      "version": 1,
      "item": "01MAH22S6A8DZFHX61S5G6JWYP",
      "comment": "The passage is about long answers, not long questions."
    }
  ]
}

HTTP/1.1 200

{
  "changed": true,
  "cursor": "124.67e391771fb3c96e",
  "results": [
    {
      "event": "01MAH23JS5Z7VZ7SSF2CH1VFG9",
      "decision": "request_revision",
      "claim": "01MAH22NJRND97N5YYNHMFCWVD",
      "version": 1
    }
  ],
  "delivery": "now"
}
```
<!-- end of generated -->

The comment stays in the ledger. The agent learns only that the human wants a revision, because a comment could carry what the auditor said. `delivery` in the answer says when it learns it. Here it revises the claim and then the inference that rests on it, whose old label is void. Both new versions are items in the queue.

**Sign an inference.** An approval returns the `basis` that came with the claim:

<!-- generated: exchange decideSign -->
```http
POST /v1/human/decisions
Idempotency-Key: 01MAH242EQ7E0N4E0NEXTNKJJC
X-Keraia-Seen: 167.9b16ee2f6c26da47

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

HTTP/1.1 200

{
  "changed": true,
  "cursor": "168.2447e22d7832210b",
  "results": [
    {
      "event": "01MAH242ET2RXD2GM5YR3QW7ZA",
      "decision": "sign",
      "claim": "01MAH22NJRVSKYCJTFJAAF56FW",
      "version": 2
    }
  ]
}
```
<!-- end of generated -->

**Run the gate.** A job of minutes: it audits what has no verdict that counts, asks the registries about retractions again, draws a random sample and builds twice. Whatever is missing becomes an obligation, for example `unsigned_inference`, `unsigned_digits`, `unsigned_authorial` and `unsigned_absence` for a missing signature. `job.job` is the ID of the event `release.started`, which is recorded before the answer.

<!-- generated: exchange startRelease | changed, cursor, release, job.job, job.kind, job.state, job.progress -->
```http
POST /v1/releases
Idempotency-Key: 01MAH24J31AA1NHSCVC1CHC676
X-Keraia-Seen: 169.1bf3c86f36eca5da

{"document": "retrieval-grounding"}

HTTP/1.1 202

{
  "changed": true,
  "cursor": "170.e994b884e87a1e0e",
  "release": "01MAH24J31QMMTENS1FD65N96Q",
  "job": {
    "job": "01MAH24J34QXP6X6MW25ADETYG",
    "kind": "release_gate",
    "state": "running",
    "progress": {"phase": "asking registries about retractions", "done": 0, "total": 2}
  }
}
```
<!-- end of generated -->

<!-- generated: exchange releaseBlocked | state, obligations, sample -->
```http
GET /v1/releases/01MAH24J31QMMTENS1FD65N96Q

HTTP/1.1 200

{
  "state": "blocked",
  "obligations": [
    {
      "code": "sample_unreviewed",
      "claim": {"claim": "01MAH22NJRR0XKH2QPHG1KJ9QG", "version": 1},
      "resolve": "decide"
    }
  ],
  "sample": {
    "population": 1,
    "claims": [{"claim": "01MAH22NJRR0XKH2QPHG1KJ9QG", "version": 1}],
    "reviewed": 0,
    "errors": 0
  }
}
```
<!-- end of generated -->

The sample is in the queue as `kind: "sample"`. After it is reviewed, start the gate again. The document has not changed, so the release keeps its ID and its sample. What the gate itself records, and decisions on its obligations, are no change either. A passed gate can be signed for 24 hours; `validUntil` has the time.

**Sign.** The screen shows the whole statement: all that a person decided about this document, from verdicts that were overruled to glossary terms that spared a number the comparison with its source (section 6.7). At its end the person types the first eight digits of `basis`, the hash of document, statement and files together. The client compares them and sends the full values:

<!-- generated: exchange sign | changed, cursor, release, job.job, job.kind, job.state -->
```http
POST /v1/releases/01MAH24J31QMMTENS1FD65N96Q/sign
Idempotency-Key: 01MAH25PZY7D4QK873GB0K6MCF
X-Keraia-Seen: 180.9c36f784f4638b76

{
  "documentHash": "sha256:5101e64287921afc20db850acfeeebd3e8ee73085c228518bc5748f0c74b36f1",
  "basis": "sha256:03368329b2a347f8459b8164c40cfcbbdb68d0fec5289eadd8d2ba555a6c725d"
}

HTTP/1.1 200

{
  "changed": true,
  "cursor": "181.ea82bcbdde8e27d7",
  "release": {
    "release": "01MAH24J31QMMTENS1FD65N96Q",
    "state": "signed",
    "documentHash": "sha256:5101e64287921afc20db850acfeeebd3e8ee73085c228518bc5748f0c74b36f1",
    "gatedAt": "2026-12-23T09:01:43.215Z",
    "signedAt": "2026-12-23T09:02:03.265Z"
  },
  "job": {"job": "01MAH25Q031TP7H4H3Y5SWBK0Y", "kind": "release_finish", "state": "running"}
}
```
<!-- end of generated -->

The signature is durable now. It covers the build the gate has stored, so nothing is built again; the job only writes the files to `out/` and the bundle. If the server dies here, it repeats the job after the restart. Afterwards `getDocument` has `output.state: "current"` with `profile: "release"`. A later `startBuild` would put a draft in place of the signed files, so a client warns before it.

<!-- generated: exchange job | kind, state, result.bundle.file, result.bundle.sha256, result.bundle.profile -->
```http
GET /v1/jobs/01MAH25Q031TP7H4H3Y5SWBK0Y

HTTP/1.1 200

{
  "kind": "release_finish",
  "state": "succeeded",
  "result": {
    "bundle": {
      "file": "bundles/retrieval-grounding-5101e6.keraia-bundle.zip",
      "sha256": "sha256:1e6ed65d77d6364eeaed5a745ba5c4985ae2b700dd85d7cf7f027bdf294a33fc",
      "profile": "release"
    }
  }
}
```
<!-- end of generated -->

### 6.2. The connection breaks, or the server restarts

1. The stream ends, or nothing arrives during three heartbeats (`hello.heartbeatMs`). The client keeps showing what it has, marked as offline, and blocks commands.
2. It waits a random time between 0 and a ceiling that starts at 250 ms and doubles up to 5 s. The ceiling goes back to 250 ms only after `caught_up`, not after a mere connection.
3. It opens `streamEvents` with the cursor of the last ledger frame it has applied. Everything missed comes first, then `caught_up`. Until then it offers no approvals.
4. It compares `hello.project` with the project it knew. Another one means another ledger: treat it like `history_diverged`. Then it compares `hello.instance`. If it differs, live text and job progress are void: read `getCapabilities`, `listJobs` and the open session again.
5. It takes open questions from `getSession`, never from replayed events.

| The stream ended | What happened | What the client does |
|---|---|---|
| after `bye` with `restarting` | Somebody restarts the server | Reconnect as above. If no server answers within 30 s, say so and offer to run the launcher |
| after `bye` with `stopping` | Somebody stopped the server | Say so. Start it again only after a key press |
| without `bye` | A crash, a sleeping machine, a lost connection | Reconnect. After three refused connections run the launcher |

A refused connection does not prove that the server is gone: a server busy for a moment also refuses. Only the launcher can tell, because it looks at the lock.

After a crash the server closes what was interrupted before it serves requests. Tool calls end as `interrupted`, model calls as aborted, and a session that was running is `paused` with `pausedFor: "restart"`. It goes on when the human says so: `resumeSession` or a message. Sessions do not start spending money by themselves. If the settings it uses, the prompts or the agent program changed meanwhile, both answer `409 settings_changed`, because one session has one set of rules. Of `[models]` only the entries of its own roles count: another choice for new sessions does not end an old one (section 6.8). The way on is a new session with `continues`.

If the answer to the stream or to a command is `409 history_diverged`, the ledger is not the one the client followed. The client drops everything it holds, starts again from `getProject`, and tells the human, because this happens only after somebody restored or replaced the ledger, or accepted the loss of events after a power cut. In the last case `ledger.recovered` has a field `lost` that says which numbers were used before.

### 6.3. The claim changed while the human was reading

The person looks at the new version of the inference. Meanwhile an audit finishes, and one of its premises becomes verified. The key press comes before the client has applied the last events. The screen is out of date, although the sentence itself is the same:

<!-- generated: exchange conflict -->
```http
POST /v1/human/decisions
Idempotency-Key: 01MAH23PPFSDD7H36J7YNT25MT
X-Keraia-Seen: 153.ec7605d16a386970

{
  "decisions": [
    {
      "decision": "sign",
      "claim": "01MAH22NJRVSKYCJTFJAAF56FW",
      "version": 2,
      "basis": "sha256:4b96be6e2711bdc714a65f139416bb06692c0077ec8388b9a163282672c8db9f",
      "item": "01MAH23N5FQ93ZN6GRXM0HE579"
    }
  ]
}

HTTP/1.1 409

{
  "error": {
    "code": "decision_conflict",
    "message": "Nothing was recorded: one decision no longer matches what was shown.",
    "applied": "no",
    "requestId": "01MAH23PN78P0KXEHMSYZ3Q7A4",
    "details": {
      "conflicts": [
        {
          "index": 0,
          "code": "basis_changed",
          "current": {
            "claim": "01MAH22NJRVSKYCJTFJAAF56FW",
            "version": 2,
            "handle": "c:vv5k5",
            "kind": "inference",
            "state": "active",
            "label": "unverified",
            "flags": ["post_audit_revision"],
            "basis": "sha256:de123de579105d062d751d8a04d772df7ef4df3f65ec83c58ead0c0f8bc6b15c"
          }
        }
      ]
    }
  }
}
```
<!-- end of generated -->

Nothing was recorded. The client shows the claim as it is now, marks what is different, and waits for a new key press. It must not send the decision again with the new basis by itself: that would approve something nobody has seen.

Several decisions in one request are atomic. If one no longer matches, none is recorded, and `conflicts` names every index that failed. The client removes those, shows them, and lets the person send the rest again. `already_decided` comes with the decision in force; to change it, name its `event` in `replaces`. Both are ULIDs; the ledger holds the hash of that event instead, and the server translates.

### 6.4. Too much at once

The server has a fixed number of slots for requests (section 8.1). When they are full, it answers at once instead of queueing without end:

<!-- generated: exchange overloaded -->
```http
POST /v1/sessions/01MAH2248V0RDRM8501A2Y1VYR/input
Idempotency-Key: 01MAH26PTRXBAXA4C77WGTJH9J
X-Keraia-Seen: 182.5e7346805bc3e3f7

{"text": "Add one more study.", "mode": "queue"}

HTTP/1.1 503

{
  "error": {
    "code": "overloaded",
    "message": "Too many requests are waiting. This attempt was not started.",
    "applied": "not_by_this_attempt",
    "requestId": "01MAH26PSGJTFRY9H66WHFGN3B",
    "retryAfterMs": 1000
  }
}
```
<!-- end of generated -->

This attempt did nothing. An earlier one with the same key may have succeeded, so `applied` is `not_by_this_attempt` and not `no`. The client waits `retryAfterMs` and a random part of it, sends the same request again, and gives up after five attempts. What it may say then follows from section 4.2.

Some operations have slots of their own, so that a person can always stop and decide:

<!-- generated: reserved operations -->
`getHealth`, `getCommand`, `abortTurn`, `answerEscalation`, `confirmPlan`, `recordDecisions`, `signRelease`, `cancelJob`.
<!-- end of generated -->

A provider or a registry that is slow is a different matter. The API stays fast, no request fails, and the reason is visible: `waiting` in the `session` frame and in jobs, and `upstreams` in the `status` frame. An HTTP 429 of this API always means a limit of this server.

### 6.5. The answer to a command is lost

The client sent a message, and the connection broke before the answer. It cannot know whether the message was recorded. Section 4.2 has the rule; this is what it looks like. As soon as there is a connection again, also after a restart of the server, the client asks:

<!-- generated: exchange commandRecorded -->
```http
GET /v1/commands/01MAH25PZY7D4QK873GB0K6MCF

HTTP/1.1 200

{"state": "recorded", "cursor": "181.ea82bcbdde8e27d7", "at": "2026-12-23T09:02:03.265Z"}
```
<!-- end of generated -->

It then reads the conversation and shows the message as sent. Because a message is no approval, it could also have sent the same request again, with the same key and body. There is still one message in the ledger:

<!-- generated: exchange inputReplayed -->
```http
POST /v1/sessions/01MAH2248V0RDRM8501A2Y1VYR/input
Idempotency-Key: 01MAH224AJZSDST01EWBMQ3750
X-Keraia-Seen: 182.5e7346805bc3e3f7

{"text": "How does retrieval grounding affect unsupported statements in question answering?", "mode": "queue"}

HTTP/1.1 202
Idempotency-Replayed: true

{"changed": true, "cursor": "5.2cf5699ee3f58628", "input": "01MAH224AN79ZJ5KSD4VR02HBS", "blockedBy": null}
```
<!-- end of generated -->

It is different when a write failed. The server then cannot know what is in the file. It becomes `read_only`, and only its successor, which reads the file again, can tell:

<!-- generated: exchange unknownOutcome -->
```http
POST /v1/sessions/01MAH2248V0RDRM8501A2Y1VYR/input
Idempotency-Key: 01MAH26PX8RY8BW00BGAJESGYD
X-Keraia-Seen: 182.5e7346805bc3e3f7

{"text": "Add one more study.", "mode": "queue"}

HTTP/1.1 503

{
  "error": {
    "code": "outcome_unknown",
    "message": "Writing to the ledger failed. The command may have been recorded.",
    "applied": "unknown",
    "requestId": "01MAH26PW0XQB97QWSVG505GCM"
  }
}
```
<!-- end of generated -->

Until then `getCommand` answers `unknown`, and other commands get `read_only`. The client offers the restart, waits for another `hello.instance`, and asks. If this was a signature that turns out not to be recorded, it says so and opens the item again; the person presses the key once more, or does not.

A client that is closed while a command is open loses the key with it. On the next start it reads the state and shows it; it does not repeat commands from memory.

### 6.6. Consent before anything leaves the machine

Importing a library identifies papers by DOI or title, which tells a registry what the person reads. The first import therefore stays local. Its result lists what would be sent, to whom, and a hash of that list. After the person agreed to this list, the client repeats the command with `consent` set to the hash. If files changed meanwhile, the answer is `409 consent_changed`, and nothing was sent. The client then imports without `consent` again, shows the new list and asks again. The consent is recorded as `human.decided`. The result of the second run has in `outbound` what is still open because a registry did not answer. The whole round is in [more.http.jsonl](examples/README.md): `importLibrary`, `jobImport`, `importChanged`, `importAgreed`, `jobImportAgreed`.

`checkBibliography` has the same choice in one field, `consentOnline`, because there the person picks one file and sees what is in it.

### 6.7. Signing against the auditor

The auditor is a model and can be wrong. A person who has read the passage may overrule it, but not by accident and not silently. For a claim with a negative verdict that counts, `allowedActions` has a `sign` with `meaning: "overrules_auditor"`, `reasonRequired: true` and `against`, the ID of that verdict. The client shows the verdict, asks for the reason, and sends both:

<!-- generated: exchange signAgainstAuditor -->
```http
POST /v1/human/decisions
Idempotency-Key: 01MAH26Q9R42RB89RV6XJYHWDB
X-Keraia-Seen: 182.5e7346805bc3e3f7

{
  "decisions": [
    {
      "decision": "sign",
      "claim": "01MAH22NJRND97N5YYNHMFCWVD",
      "version": 1,
      "basis": "sha256:7f1c49cdc7d0adfa0c961083948677cf593eb8ea91c82e6a1138625a4aaf1ab4",
      "against": "01MAH22RF7XMGTVXC55FM9RA8Y",
      "reason": "The passage calls answers above 400 words long; the sentence means the same."
    }
  ]
}

HTTP/1.1 200

{
  "changed": true,
  "cursor": "194.97afe9f8a6a0fd23",
  "results": [
    {
      "event": "01MAH26Q8GFQEEKHHGH98FBSFS",
      "decision": "sign",
      "claim": "01MAH22NJRND97N5YYNHMFCWVD",
      "version": 1
    }
  ]
}
```
<!-- end of generated -->

- The signature lifts the one verdict it names. If another negative verdict counts later, the claim is `rejected` again until the person has seen that one and signs again.
- `against` is required exactly when a negative verdict counts at the moment of the command. A `sign` without it is then a `decision_conflict`, and so is one that names a verdict that does not count (any more). A verdict that arrived a second ago is therefore never overruled unseen:

<!-- generated: exchange againstMismatch | error.code, error.applied, error.details.conflicts -->
```http
POST /v1/human/decisions
Idempotency-Key: 01MAH26QB0GE1M5BMDG931CV3Q
X-Keraia-Seen: 182.5e7346805bc3e3f7

{
  "decisions": [
    {
      "decision": "sign",
      "claim": "01MAH22NJRND97N5YYNHMFCWVD",
      "version": 1,
      "basis": "sha256:7f1c49cdc7d0adfa0c961083948677cf593eb8ea91c82e6a1138625a4aaf1ab4"
    }
  ]
}

HTTP/1.1 409

{
  "error": {
    "code": "decision_conflict",
    "applied": "no",
    "details": {
      "conflicts": [
        {
          "index": 0,
          "code": "against_mismatch",
          "current": {
            "claim": "01MAH22NJRND97N5YYNHMFCWVD",
            "version": 1,
            "handle": "c:4xnrr",
            "kind": "paraphrase",
            "state": "active",
            "label": "rejected",
            "by": "M",
            "reason": "partially_supported",
            "flags": [],
            "basis": "sha256:7f1c49cdc7d0adfa0c961083948677cf593eb8ea91c82e6a1138625a4aaf1ab4"
          }
        }
      ]
    }
  }
}
```
<!-- end of generated -->

- The statement of every later release lists the claim with the verdict and the reason, under `signedAgainstAuditor`.
- **A number of the author** may need such a word, too. `numbers` in `getClaim` says of each what the ledger knows. For one that the agent had typed before any command printed it (`number_typed`), or that was computed from nothing but files of the agent (`own_data`), the `sign` with `vouches_for_number` has `origins`. Show the number with what that means (guide 6.2) and send the list back unchanged. Without it, or with another one, the answer is `decision_conflict` with `origins_mismatch`. Neither origin is an accusation: a simulation has them in good faith, but whoever reads "measured" has to hear it from a person who knows.
- A **quotation** repeats its source word for word, whatever the auditor says. What it can say is that the text around the passage takes the words back or gives them another meaning. That verdict has the reason `out_of_context` and changes no label: the quotation stays `verified` by `D` and gets the flag `out_of_context`. But a release owes `disputed_quote` until a person has signed against the verdict in this way, or the quotation is changed or gone.

**The statement** has eleven parts. An empty list means "none".

| Field | What it lists |
|---|---|
| `signedAgainstAuditor` | Claims in the text although the auditor rejected them, with the verdict and the reason |
| `acceptedUnverified` | Claims accepted without verification |
| `overrides` | Results of source checks that were lifted, with the reason |
| `acknowledged` | Obligations that were accepted instead of met, such as a weak auditor, with the reason |
| `rejected` | Claims left out because they are rejected |
| `retracted` | Claims a person took out |
| `webSources` | Web pages the text rests on |
| `glossaryTerms` | Terms that spared a number the comparison with its source, and the claims where they did |
| `authorial` | Sentences and section titles without a source, in the name of the author. In a `ready` release each is signed |
| `signed` | What a person signed without contradicting the auditor. The sentences of `authorial` are here again, and so are the statements that a search found nothing |
| `signedPlan` | The signature under the plan, if the policy asks for one |

What was acknowledged is no longer among the `obligations`: these are only the ones neither met nor accepted.

### 6.8. Choosing the models

Each role can be filled in three ways, in any mixture: the agent of a vendor through the client the person has installed and signed in to, a provider with an API key, or a local model. The choice belongs to the project and lives in keraia.toml and nowhere else. What there is to choose from belongs to the computer: `listServices` gives the same list in every project. Keraia gives advice (`suggestions`) and never changes the choice by itself, neither to another model nor to a paid key.

| Step | Operation | Leaves the computer |
|---|---|---|
| What is set | `getSettings` | nothing |
| What there is | `listServices` | nothing. Only local servers on loopback addresses are asked |
| Is this one ready, and which models has it | `askService`, on a key press | a request with the person's key to the provider's own address, or whatever the vendor's client sends when it starts. No text of the project |
| What would change | `previewSettings` | nothing |
| Do it | `applySettings`, an approval | nothing yet; from the next session on, what the preview says |

**Is this the first run?** `setup.needed` says so. It is computed from the state: the generator has never been given a model, or the one it has lacks something only the person can supply. Nothing is stored, so skipping is always possible and leaves the question open. Who wants to work without a writing model chooses `none` for the generator. Then its state is `disabled` and nobody asks again. A role the file does not mention is `never_set`. Both leave the role empty, and rule checks, the library and the bibliography check work either way.

**Two steps.** The preview is complete: every line that would be written, all roles as they would be, everybody who would get text. This is what a first choice looks like to the person's client:

<!-- generated: exchange previewSettings | changes, destinations, consent -->
```http
POST /v1/settings/preview
Idempotency-Key: 01MAH270EPMRXQA8CCDR3JJ9QB
X-Keraia-Seen: 200.1bd4eb9e15f36192

{
  "revision": "sha256:693b4cc19abbe40faa4761586122424f392b80ab6bb2f8f57dbd21ef5869d396",
  "roles": {
    "generator": {"use": "service", "service": "claude-agent", "model": "claude-opus-5-6"},
    "extractor": {"use": "service", "service": "ollama", "model": "example-new:30b"},
    "auditor": {"use": "service", "service": "google", "model": "gemini-helium"}
  }
}

HTTP/1.1 200

{
  "changes": [
    {"name": "models.claude-agent.service", "value": "\"claude-agent\"", "by": "choice"},
    {"name": "models.claude-agent.provider", "value": "\"claude-cli\"", "by": "choice"},
    {"name": "models.claude-agent.model", "value": "\"claude-opus-5-6\"", "by": "choice"},
    {"name": "models.ollama.service", "value": "\"ollama\"", "by": "choice"},
    {"name": "models.ollama.provider", "value": "\"openai-chat\"", "by": "choice"},
    {"name": "models.ollama.model", "value": "\"example-new:30b\"", "by": "choice"},
    {"name": "models.google.service", "value": "\"google\"", "by": "choice"},
    {"name": "models.google.provider", "value": "\"gemini\"", "by": "choice"},
    {"name": "models.google.model", "value": "\"gemini-helium\"", "by": "choice"},
    {"name": "roles.generator", "value": "\"claude-agent\"", "by": "choice"},
    {"name": "roles.extractor", "value": "\"ollama\"", "by": "choice"},
    {"name": "roles.auditor", "value": "\"google\"", "by": "choice"}
  ],
  "destinations": [
    {
      "service": "claude-agent",
      "name": "Claude Agent",
      "connection": "agent",
      "roles": ["generator"],
      "sends": ["conversation", "draft", "source_texts", "work_files"],
      "isNew": true,
      "passesOn": false,
      "terms": [
        {
          "plan": "any",
          "training": "unknown",
          "humanReview": "unknown",
          "note": "Depends on the account the client is signed in with. Example text.",
          "source": "https://example.org/terms",
          "date": "2026-12-23"
        }
      ]
    },
    {
      "service": "google",
      "name": "Google",
      "connection": "api_key",
      "host": "generativelanguage.googleapis.com",
      "keyVariable": "GEMINI_API_KEY",
      "roles": ["auditor"],
      "sends": ["sentences"],
      "isNew": true,
      "passesOn": false,
      "terms": [
        {
          "plan": "free",
          "training": "yes",
          "humanReview": "yes",
          "note": "On unpaid use people may read what you send. In the EEA, Switzerland and the UK only paid use is allowed.",
          "source": "https://aistudio.google.com/docs/terms",
          "date": "2026-12-23"
        },
        {
          "plan": "paid",
          "training": "unknown",
          "humanReview": "unknown",
          "note": "Not looked up for this example.",
          "source": "https://aistudio.google.com/docs/terms",
          "date": "2026-12-23"
        }
      ]
    }
  ],
  "consent": "sha256:017f205a7666c065ff1d10e35b5b2e0c56d35d03c8541308c24b8d11198898e0"
}
```
<!-- end of generated -->

`applySettings` repeats the request and adds `consent`. The server computes the preview again and compares. If the file has changed since `revision`, the answer is `content_changed`; if the outcome is another one for any other reason, such as new terms in the catalogue, it is `consent_changed`. In both cases nothing has happened, and the client shows a new preview.

**`consent` is missing** when something keeps the choice from being applied. The entries of `problems` with `blocks: true` say what: a model that can neither call tools nor follow a schema as the generator, a use the vendor's terms forbid, a key that would cross the network unencrypted, a file the server cannot edit safely. Everything else is said and allowed: a key that is not there yet, a server that is down, an unknown model, an auditor of the generator's family.

**What a model can do** comes from the catalogue. It cannot know the models of a server on the person's own computer or at an address they entered. For these a choice for the generator may also write `capabilities = { tools = true }`: if the server on this computer has reported it, the line has `reportedBy` with the name of that server, and at an own address it is an assumption, which the problem `unknown_model` says. In both cases nobody has checked it, and the person confirms it with the rest. For every other service nothing is declared.

**Consent.** `destinations` names everybody outside this computer who would get text, with the kinds of text and the roles that send it. `isNew` marks what the settings in force do not send. Applying is the consent to exactly this list; it is recorded as `human.decided` with `decision: "choose_models"` and the person as actor. Two things a client has to say, because the server cannot know more:

- For an agent there is no `host`. The vendor's client sends the text on, and its own settings decide where.
- A local server can pass text on. Where it admits that (`runsOn: elsewhere`), it is listed as a destination like any other. Where nobody knows (`unknown`), it is not.

**Who pays** is in `pays` and `price` of each entry. The API gives prices per token and no estimate of a bill.

**A colleague** is a role like the others, and the only one that nobody misses: without it the agent has no such tool, and nothing else changes. Its questions, the passages with them and everything it reads go to its vendor. That stands in `destinations` like every consent, and `usage` has a row for it once it was used.

**The clients of vendors** need three sentences before the first use, and `terms` of `claude-agent` and `codex` has them: whose limits are used and what happens after that, what the vendor says about programs like this one, and, for Claude, that its client sends the e-mail address of the account to Anthropic with each request. A client whose requests Keraia cannot keep clean is `not_isolated` and gets nothing; the problem at the role says why and what helps. Before the first call of a session the server asks the client again who pays, without a prompt. If that is not the plan and no person has seen it, the call does not start and the session pauses. The same happens when an answer says that the plan is used up and the vendor has gone on with paid credits. `askService` shows the person what it costs now, and with that the session can go on.

**Independence** of the auditor comes from the server (`independence`), and a client never computes it. The auditor is compared with everybody who takes part, the colleague included. `documents` names unreleased documents in which a model of the auditor's family took part, by writing text or by answering the agent, although nobody of that family would now. For labels the model that has answered counts, not the settings (`VerifierIdentity`).

**What a change does to running work.** Nothing. Live sessions keep their models, also after a restart of the server, because applying never changes an entry of `[models]`: it adds one, or uses one that is equal. `sessions` lists them. A document moves to the new models with a new session that `continues` the live one. This goes for the auditor, too: an audit uses the one its document's session has.

**Edits by hand.** Anybody may edit keraia.toml at any time, and nothing happens until the person says so. `file.state` turns to `edited`, and `file.edited` names what differs in `[models]` and `[roles]`. A preview without `roles` shows these lines, and applying it puts them in force; together with a choice they appear with `by: "file"`. What is in `needsRestart` takes a restart, and there the launcher asks (section 3.4). No event tells of such an edit. If the file is not valid or cannot be read, the settings of before stay in use, and a preview answers `settings_invalid`.

**Keys.** No field of this API takes a key, and none returns one. The server reports the name of the variable and whether its own process has it. A variable that the person sets later in a shell reaches the server only when it is restarted from that shell. A value that looks like a key, or the name of a variable that holds the sign-in of a client, is refused with `invalid_request`; the answer names the field and does not repeat the value. A variable that the catalogue assigns to one service goes to that service only: for an address of your own the key needs a variable of its own. Keraia never signs in to an account. `setUp.command` is a line to print.

## 7. Jobs

A job is a resource, not a ledger entity. What it achieves is in the ledger; the job tells how far it is.

| State | Meaning |
|---|---|
| `queued`, `running` | `progress` has a phase and counts; `waiting` says what it waits for |
| `succeeded` | `result` has one field, named by the kind |
| `failed` | `error` says why |
| `cancelled` | Somebody asked for it |
| `interrupted` | The server stopped while it ran. Only for audits and gates, see below |

- **Starting twice.** An equal job that runs already is returned with `changed: false`. A job of the same kind with other parameters is `409 job_conflict`.
- **IDs.** The ID of an audit is the `id` of its event `audit.started`, that of a gate the `id` of its `release.started`. Both are durable before the 202.
- **Continuing.** There is no resume. Send the command again with a new key: verdicts, snapshots and samples are in the ledger and are not made again.
- **Cancelling** is a request. The job stops at the next safe point, and what it recorded stays. A cancelled audit ends with `audit.completed` and `outcome: "aborted"`.
- **Restart.** Jobs are not started again by themselves, except `release_finish`, which completes a signature. Others would spend money without anybody asking. An audit or a gate that a crash cut off appears as `interrupted`. Builds, exports, imports and checks leave no trace of their start: after a crash `getJob` answers `404 not_found`, and the client offers to run them again.
- **Keeping.** The server remembers running jobs and the last 200 finished ones for the life of the process. The lasting outcome is in `getDocument`, `getRelease` and the ledger.
- **`notWritten`** in the result of `release_finish` names files in `out/` that somebody had edited. They were left alone. The signed bytes are in the bundle, and a client says both.
- `job` frames carry the state without `result`; read that with `getJob`. `revision` tells which of two copies is newer.
- **Probes** are planted errors that test the auditor, and a few honest statements beside them, which tell an auditor that judges from one that rejects everything (`controls`). An audit counts claims and probes together, `probe.recorded` is always a withheld event, and nothing shows which is which while the audit runs. Its result has the totals.

## 8. Limits and waiting times

### 8.1. Limits

`Capabilities.limits` has the values a client needs. Do not write them into a client. They are *estimated* from measurements and from what one person does (`server.md`, section 2).

| Limit | Value | When it is reached |
|---|---|---|
| Request body | 1 MiB; 4 MiB for `checkBibliography` | `413 payload_too_large` |
| Message to the agent | 256 KiB | `413 payload_too_large` |
| Page | 100 by default, 500 at most | `400 invalid_request` |
| Page of raw ledger events | also at most 4 MiB | the page ends early, `more: true` |
| Decisions in one request | 200 | `400 invalid_request` |
| Requests at the same time | 64, and 8 more for reserved operations | `503 overloaded` |
| Time for a query | 10 s | `503 overloaded` |
| Events of one command | 4,096, and 4 MiB | `413 payload_too_large` |
| Streams | 32 | `429 too_many_streams` |
| Frame | 64 KiB; long texts are cut and marked `truncated` | the rest is in the blob |
| Running sessions | 4 | others wait: `waiting.on: "slot"` |
| Messages the agent has not read | 32 per session | `429 input_queue_full` |
| Jobs | 2 running, 32 queued | `429 too_many_jobs` |
| Conversation text in a list | 64 KiB per entry | `truncated`, the rest in `blob` |

Messages the server writes to the agent, for example that a revision is wanted, do not count towards the 32. No setting changes these limits in version 0.1.0.

`429` means a countable limit that the client can lower by closing or waiting for something. `503 overloaded` means the server as a whole is busy. Both carry `retryAfterMs`, and the header `Retry-After` with the same time in whole seconds, rounded up. The two stops, `abortTurn` and `cancelJob`, are never refused with `overloaded`.

### 8.2. Waiting times

How long a client waits is its own matter, so no answer of the server has these values. They are constants of the client, except the pause between heartbeats, which comes with `hello`.

| The client waits for | How long | Then |
|---|---|---|
| The launcher | until it exits; the launcher sets the limit | show its line |
| `hello` | 10 s | count it as a refused connection |
| Any byte on the stream | three times `hello.heartbeatMs`, so 45 s as a rule | reconnect |
| The next attempt to connect | random, 0 to a ceiling of 250 ms that doubles up to 5 s | after three refused connections run the launcher |
| A server that said `restarting` | 30 s | offer to run the launcher |
| The answer to a command | 20 s | section 4.2 |
| The next attempt after `overloaded`, `starting` or `command_in_progress` | `retryAfterMs` and a random part of it, five attempts at most | section 4.2 |

On the other side the server gives a query 10 s (`overloaded`), waits 5 s for the first request with a repeated key (`command_in_progress`), and when a provider names a time to wait, accepts at most 300 s (`rate_limited`).

## 9. Errors

One format for all. Only the runtime, which refuses some requests before the server sees them, may answer without a body, for example with 413.

<!-- generated: response body diverged -->
```json
{
  "error": {
    "code": "history_diverged",
    "message": "This ledger does not have the event at that position.",
    "applied": "no",
    "requestId": "01MAH26PX88RS1E28H0S3SPKP5",
    "details": {"head": "182.5e7346805bc3e3f7"}
  }
}
```
<!-- end of generated -->

`message` is one English sentence for a person. It contains no text from models, sources or files, and is not for parsing. `code` is for programs; an unknown code is handled by its status. `requestId` finds the entry in the log of the server.

| Status | Code | Meaning | What the client does | `details` |
|---|---|---|---|---|
| 400 | `invalid_request` | The body, a parameter or a path does not match the contract: bad JSON, unknown field, duplicate key, wrong type | A bug in the client. Show `message`, log `details.fields` | `fields` |
| 400 | `invalid_cursor` | `after`, `Last-Event-ID` or `X-Keraia-Seen` is missing or has the wrong form | A bug in the client. Load the snapshot and use its cursor |  |
| 400 | `idempotency_key_invalid` | The key is missing or malformed | A bug in the client |  |
| 401 | `token_required` | TCP only: no token, or a wrong one | Read the token file again once; it changes with every start |  |
| 403 | `client_header_required` | `X-Keraia-Client` is missing | A bug in the client |  |
| 403 | `origin_refused` | The request comes from a web page of another origin | Nothing to do for a terminal client |  |
| 403 | `blob_not_served` | The bytes exist, but their kind is never served: raw model traffic, raw registry answers | Do not offer the link |  |
| 404 | `not_found` | No such object in this project | Drop the reference and read the list again |  |
| 404 | `blob_missing` | The ledger names the bytes, the file is gone | Say so, never show an empty text; `keraia-kernel verify` tells what else is affected |  |
| 405 | `method_not_allowed` | The path exists, the method does not. Also the answer to `OPTIONS`, unless the origin is allowed | A bug in the client |  |
| 409 | `command_in_progress` | The first request with this key is still running after 5 s | Wait `retryAfterMs`, send the same request again |  |
| 409 | `history_diverged` | The ledger does not have the event the client names: it was restored, replaced or lost its end. Nothing with this key is recorded in the ledger as it is now | Section 6.2: drop everything held in memory, load the snapshot, open a new stream. Tell the human | `head` |
| 409 | `version_conflict` | The claim has a newer version | Show the new version; never apply the edit by itself | `current` |
| 409 | `decision_conflict` | At least one decision no longer matches what was shown. Nothing was recorded | Sections 6.3 and 6.7 | `conflicts` |
| 409 | `claim_not_active` | The claim was retracted meanwhile | Read it again, close the form | `current` |
| 409 | `plan_superseded` | A newer version of the plan exists | Show `details.plan` | `plan` |
| 409 | `plan_already_confirmed` | Somebody confirmed first | Show the plan in force; not an error for the human | `plan` |
| 409 | `slug_taken` | Another document has this slug | Ask for another one |  |
| 409 | `session_active` | The document already has a live session | Open `details.session`, or name it in `continues` after asking | `session` |
| 409 | `session_ended` | The session accepts nothing more | Offer a new session with `continues` |  |
| 409 | `session_busy` | The state of a session forbids this: it runs, or it waits for an answer | Show the state | `session` |
| 409 | `settings_changed` | The settings, prompts or programs are not those the session began with. Nothing was recorded | Show `details.changed`; offer a new session with `continues`. Keep the draft | `changed` |
| 409 | `already_answered` | The question was answered, perhaps by another client | Show `details.answer` | `answer` |
| 409 | `branch_changed` | Another branch became active | Read the document again and ask again | `branch` |
| 409 | `content_changed` | The file differs from what the client saw: one of the workspace, or keraia.toml | Read the workspace, or `getSettings`, again. Keep the choices and make a new preview | `sha256` |
| 409 | `workspace_busy` | A shell command is running; `work/` is locked | Wait for `exec.completed` |  |
| 409 | `output_modified` | Files under `out/` were changed by hand after the last build | Show `details.files`; overwrite only after a clear yes, with `replaceModified` | `files` |
| 409 | `output_blocked` | There is a link where the build writes, or something else than a folder where one belongs. Keraia neither follows such a thing nor moves it | Show `details.files`. The person has to move them away; `replaceModified` does not help | `files` |
| 409 | `nothing_submitted` | There is nothing to audit or release yet | Say so |  |
| 409 | `release_not_ready` | The gate has not passed | Show the obligations |  |
| 409 | `release_stale` | Something the signature covers has changed since the gate, or the gate is more than 24 hours old | Show `details.staleReason`; run the gate again | `staleReason` |
| 409 | `release_already_signed` | The release is signed | Read it again |  |
| 409 | `consent_changed` | The list of what would be sent, or the preview of the settings, differs from the one that was shown | Show the new one, ask again | `consent` |
| 409 | `job_conflict` | A job of this kind runs with other parameters, or this job cannot be cancelled | Show the running job | `job` |
| 413 | `payload_too_large` | The body exceeds the limit, or the command would write more than 4,096 events or 4 MiB. The runtime may answer 413 without a body | Shorten the text, or send less at once | `limit` |
| 415 | `unsupported_media_type` | The body is not `application/json` in UTF-8 | A bug in the client |  |
| 416 | `range_not_satisfiable` | The range lies outside the content | Read `Content-Range`, correct it |  |
| 421 | `bad_host` | `Host` is not one of the names of this server | Use the endpoint from `server.json` |  |
| 422 | `idempotency_key_reused` | The key belongs to a request with another body, or `getCommand` has already called it `not_recorded` | One key per intention, and a new one after `not_recorded` |  |
| 422 | `claim_checks_failed` | The edited text fails a binding check. Nothing was recorded | Keep the text in the editor, show `details.problems` | `problems` |
| 422 | `decision_not_allowed` | The rules forbid this decision here, for example accepting a claim whose binding check failed | Read `allowedActions` again |  |
| 422 | `single_decision_required` | This kind of decision goes one per request | Send one at a time, each after its own key press | `decision` |
| 422 | `not_branchable` | The event is not a point where a session can split | Choose a finished turn |  |
| 422 | `not_configured` | A role, a folder, a key or a service is missing in the configuration of the running server | Name `details.setting`. For a role offer the choice of models (section 6.8). A variable that the human has just set needs a restart, because the server reads its environment only at its start | `setting` |
| 422 | `settings_invalid` | keraia.toml or policy.toml was changed and is not valid now, or the server cannot read or write it | Show `details.fields`; try again after the file was corrected | `fields` |
| 422 | `path_refused` | The path leaves the allowed folder or names no regular file | Say so |  |
| 429 | `too_many_streams` | All stream slots are taken | Wait, close a stream of your own | `limit` |
| 429 | `too_many_jobs` | The job queue is full | Offer to retry; do not loop | `limit` |
| 429 | `input_queue_full` | Too many messages of the human are waiting for the agent | Wait until it has read some | `limit` |
| 500 | `internal` | A fault in the server. The log has the `requestId` | Queries: retry once. Commands: ask `getCommand` |  |
| 500 | `blob_corrupt` | The stored bytes do not match their hash | Do not show them as evidence. Suggest `keraia-kernel verify` |  |
| 501 | `not_implemented` | The operation is in the contract, not in this server | Hide the feature; ask `getCapabilities` first |  |
| 503 | `starting` | The ledger is being checked. This attempt was not started | Show progress, poll `getHealth` | `done`, `total` |
| 503 | `stopping` | The server is going down. This attempt was not started | Section 6.2 |  |
| 503 | `read_only` | The ledger cannot be written until the server is restarted: failed write, full disk, lost lock. This attempt was not recorded | Keep showing; block commands except stops; show the reason from `status`; offer a restart |  |
| 503 | `overloaded` | Too many requests wait. This attempt was not started | Wait `retryAfterMs` with jitter, then the same request again |  |
| 503 | `outcome_unknown` | Writing failed. The command may have been recorded | Section 6.5: offer the restart, then ask `getCommand` |  |

What became of the command is in `applied`, and section 4.2 has the table for it. The table here says what is wrong and what to do about it.

`method_not_allowed` stands at no operation in `openapi.yaml`: it is the answer of a path to a method that it does not have, and the header `Allow` names those it has.

Two codes for a body that is not accepted: 400 when the shape is wrong and any server would refuse it, 422 when the shape is right and the rules of the kernel say no.

## 10. Security

Whom the server trusts, and how the socket and the port are protected, is in `server.md`, section 1. Two things concern every client.

### 10.1. Hostile text

Escape sequences in a terminal can move the cursor, change colours, write to the clipboard or rewrite lines above. A paper could draw a green check mark next to a false claim. Three layers prevent it: the server cleans `DisplayText`, status marks come only as segments the kernel made, and the client cleans everything again before printing. The client must not trust the first layer, since `VerbatimText` passes it unchanged.

Raw bytes come only from `getBlob`, always as `application/octet-stream` and as an attachment. An HTML page saved as a source must never run in the origin of the API.

### 10.2. Which operations are the human acting

`x-keraia-acts-as: human` in the contract. The server takes the identity from the account its process runs under, not from the request and not from an environment variable. No request has a field for an actor, a time or an automatic mode, except `autoConfirmPlan`, which removes the human from the record instead of adding one.

A client must ask for a deliberate key press for each operation marked `x-keraia-approval`, must never repeat one by itself (section 4.2), and must not offer "sign all". The contract has no request that means it. Where many sentences without a source wait, each still gets a key press of its own while it is on the screen (`tui-guide.md`, section 6.7).

The choice of models belongs to the person as well. The agent has no tool for it, its sandbox reaches neither the socket nor keraia.toml, and no text of a model leads to a change of settings.

Whoever can speak to the socket is the human, as far as the server can tell. An agent that read a verdict in a message could write its text to please the auditor. So a client never puts an answer marked `x-keraia-exposes` into a message.

## 11. Versions

- The path has the major version. `Health.api` has `major`, `minor` and `stability`. While `stability` is `preview`, a minor version may break; the reference for the first server is this version.
- After that, within a major version only additions: operations, optional request fields, response fields, enumeration values, event types, frame names. Clients must tolerate all of them (section 4.4).
- Removing something takes a new major version. Before that the operation is listed in `Capabilities.deprecated` with its replacement, and its answers carry `Deprecation` and `Sunset` headers for at least two minor versions.
- `Capabilities.operations` says what a server has. A client asks it instead of comparing versions.
- A client with a higher `major` than the server, or the other way round, says so and stops. Server and terminal client are shipped together, so this happens only when an old server is still running: offer to restart it.
- The format of the ledger has its own version (`health.ledger.format`) and changes independently.

### 11.1. Changes

Since the version of commit d60f698 (2026-12-23). All additions; a client of that version goes on working, if it treats unknown values as section 4.4 says.

- **Agents of different vendors work together** (section 1, "Conversation with a colleague", and 6.8). Everything new is optional or a new value of an open list. New role `colleague` in `Role`, and an optional field of that name in `Roles`, `RoleChoices`, `ModelSetup.roles`, `ServiceModel.fits` and `NewSession.roles`; `usage` has a row for it only if one was used. New state and problem `not_isolated` of the client of a vendor. New `waiting.on: "colleague"`. New optional `askedBy` in `SessionSummary`, `session` in `ToolRefs`, `asked` in the events `session.branched` and `input.received`; the origin `agent` in `ServiceMessage` and `input.received`, in the first with an optional `from`. Without a change of shape: `usage` of a session includes its conversations; `Independence`, `VerifierIdentity.relation` and `generatorFamilies` compare with everybody whose model took part; `unknownCalls` contains requests that the client of a vendor sent by itself; `session.ended` can come for several sessions in one command, because conversations end with the session that asked. A project without a colleague sees none of this but the empty role in the settings.
- **Choosing the models** (section 6.8, guide 5.9). New: `getSettings`, `listServices`, `askService`, `previewSettings`, `applySettings`. No new error codes: `content_changed` and `consent_changed` cover the settings, too. `human.decided` has the new `decision` `choose_models` with `roles` and `destinations`. A session survives a restart although the choice for new sessions has changed. The mock has a working settings screen, the option `--first-run` and the trouble `edit`.
- **Four optional fields**, from the questions of the first client. `lastUsed` in `getProject`: the document and session a person acted in last. `before` in each entry of `omitted`, and `omittedTotal`, in `renderDocument`: the place of a gap inside its paragraph, and the number of all gaps. `title` in `getRelease`: the title that is signed. A client works without them; the server has to send them (catalogue READ-16, READ-17, RELEASE-02).
- `paragraph` in `omitted` is now said to be the index in `paragraphs`, and a paragraph of which nothing is left stays there with empty `claims`.
- The examples have a complete round of consent to an import, and files as raw bytes (`bodyBase64`), among them a PDF whose hash is its snapshot ID. The mock serves both.
- **Statements that a search found nothing need a signature** (`absence`). New values: the queue kind `absence`, the obligation `unsigned_absence`, and the `meaning` `vouches_for_absence` of a `sign`. New optional fields: `traces` in the items of `listQueue`, and `limits` in every search. A client that does not know the new `meaning` shows it with a warning and as the word it is (guide 6.2). New in the guide: section 6.8, what a person has to see before they sign one.
- New obligation `document_empty`, with the new value `write` of `resolve`: something has to be written before the gate can pass. New reasons of a check: `cut_sentence`, a quotation that is not a whole sentence, and `out_of_context`, a quotation that its neighbours take back.
- **What the authors of the server found.** New launcher codes `ledger_unreadable`, `stopping` and `internal` (section 3.1); the last two were printed before and not documented. New warnings `clock_behind` and `log_unwritable` in `status.warnings`. New error code `output_blocked`: a link is in the way of a build, and `replaceModified` cannot help. New event type `withheld.event` for an event that does not fit into a frame.
- The question of trust also lists protections that were loosened since the person allowed the project, and does not come for changes to the stricter side (section 3.4).
- Said more exactly, with no change for a client that follows section 4: the `cursor` of a repeated command that starts a job, and when `getCommand` answers `unknown` or `not_recorded` (section 4.2); a stored text that is missing (section 4.4); the states of `output`; the header `Retry-After` (section 8.1); the ledger events that `confirmPlan`, `answerEscalation`, `branchSession`, `startBuild` and `startRelease` may or will record. `askService`, `previewSettings` and `applySettings` no longer list three errors that they never give.
- Names of models, projects and tools, and some titles and authors, are now marked as `DisplayText` with their origin. They were cleaned before.
- The launcher names settings as the file does: `models.main.base_url`, not `providers.main.base_url` as the example said.
- **Every sentence without a source needs a signature**, section titles included, not only those with a number. New values: the queue kind `authorial`, the obligation `unsigned_authorial`, and the `meaning` `vouches_for_sentence` of a `sign`. In the statement of a `ready` release every sentence of `authorial` is now signed, and `signed` repeats them. New in the guide: section 6.7, how to sign many of them quickly.
- **Quotations are whole sentences** of the source. A `{q}` line in `editClaim` whose anchor is a part of a sentence is refused.
- In the label column of the terminal client a word may stand for the class: `verified by rule`, `by model`, `by person` (guide 4.3).
- New flag `replaced`: a retracted article has a corrected version in its place.
- **More that only a person can answer for.** New obligation `disputed_quote`: the auditor sees that the text around a quotation takes it back (section 6.7). `unsigned_plan` now names its `plan` and comes whenever no person has read the title of the document in a plan; `confirmPlan` without edits signs a plan that only the kernel had confirmed. The signature on a section title lapses when the agent changes something under it.
- **Where a number of the author comes from.** New: `numbers` in `getClaim`, `origins` in `allowedActions`, in the request, in the decision and in `unsigned_digits`, and the conflict `origins_mismatch` (section 6.7, guide 6.2). A client that does not send `origins` cannot sign such a number.
- New flags `out_of_context`, `points_back`, `number_typed`, `own_data` and `unit_differs`, new reasons `number_typed` and `own_data`.
- The recorded session has a second sentence without a source, two more decisions (signing both), and other IDs. Its auditor is called `gemini-helium`, like the default. Its entry has the provider `openai-chat`; a new choice of Google writes `gemini`. The mock refuses several approvals in one request with `single_decision_required`, as a server does.

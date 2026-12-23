# Keraia server API

Status: contract version 1.0, preview. No server implements it yet. Written so that a terminal client and the server can be built independently, by people who never talk to each other.

| File | What it settles |
|---|---|
| [openapi.yaml](openapi.yaml) | Every operation, schema and error code. The authority on shapes. |
| [events.md](events.md) | The event stream: frames, order, resuming, every event type. The authority on the stream. |
| This file | Behaviour that a schema cannot express: guarantees, flows, limits, security, and why it is built this way. |
| [tui-guide.md](tui-guide.md) | How a terminal client uses the API, screen by screen, with an acceptance checklist. |
| [examples/](examples/README.md) | A synthetic recorded session to replay as a mock before a server exists. |

If two files disagree, the one named as authority wins, and the disagreement is a bug to report. "Must" is a requirement. Numbers are marked *measured* or *estimated* (section 8).

Build a client from `tui-guide.md` and look things up here. Build the server from this file, `events.md` and `openapi.yaml`.

## 1. Concepts

**Project.** A folder. One server process serves exactly one project and holds its lock.

**Ledger.** The append-only, hash-chained file of everything that happened. The kernel inside the server is its only writer. All other state is computed from it, so any answer of this API can be computed again.

**Cursor.** A position in the ledger, written `<seq>.<16 hex digits>`. The digits are the start of the hash of the event at that position. They let the server notice a client that followed another history, for example before a restore from a backup.

**Session.** One stretch of conversation with the agent about one document. A document has at most one live session. While a session is `running` it has a `turn`, the stretch of work that `abortTurn` stops.

**Claim.** One sentence of the document with its evidence. The ULID stays the same when the text changes, so a claim is always named together with its `version`.

**Label.** `verified`, `rejected`, `unverified`, `accepted_unverified`, `authorial`, or `pending` while a required check runs. The kernel computes it. No client ever does.

**Basis.** A hash of everything a label rests on: the version of the claim, the results of its checks, its premises with their versions and labels, and the decision in force. An approval sends the basis back, which proves what the person had on the screen.

**Work text.** Whatever the agent says outside the claim channel. It arrives as `WorkText` with `channel: "work"` and `verified: false`. These two fields have no other possible value.

**Queue.** What needs the human, most urgent first.

**Release.** One attempt to turn the current document into a signed text. Its gate lists obligations; when none is left, the human can sign.

**Job.** Work that outlives a request: audits, builds, gates, exports, imports.

## 2. Guarantees

A server that breaks one of these is wrong, whatever else it does. Clients may rely on them without checking.

1. **Durable before visible.** No response, projection, stream frame or log line shows an event before the write that contains it was synced. How far a sync reaches is in `health.ledger.durability` (section 8.4).
2. **One order.** Every client sees the same events in the same order, with `seq` rising by exactly one. A step larger than one is a gap and means a fault (`events.md`, section 4).
3. **Read your writes.** The response to a command carries a `cursor`. Every read that starts after that response includes the command. Nothing is promised about whether the response or the stream frame arrives first.
4. **A command counts once.** The same `Idempotency-Key` with the same body has one effect, also across lost connections and restarts.
5. **Refused means nothing happened.** An error with `applied: "no"` recorded nothing. The only other value is `unknown`, and repeating the command with the same key resolves it.
6. **Work text never looks verified.** It has its own type. No field of the API can carry the statement that such text is verified.
7. **Only shown content can be approved.** An approval that does not match the present `basis` fails, and nothing is recorded.
8. **The human acts only through commands.** No chat message, no option written by the model, no setting and no timer signs, confirms, accepts or overrides. The one exception is chosen by the human in advance and visible forever: `autoConfirmPlan` is recorded with the kernel as actor and `auto: true`.
9. **Verdicts stay with the human.** Auditor verdicts and probe results appear only in answers marked `x-keraia-exposes`. The server never puts them into anything the agent can read.
10. **Private settings stay inside.** Provider addresses, variable names that hold keys, contact addresses and absolute paths of libraries are in no response, event, error or log line. The API says whether something is configured, never its value.

## 3. Starting and finding the server

A client does not start a server by itself and does not guess the socket path. It runs the launcher, `keraia serve --detach`, from the project folder. The launcher starts a server if none runs, waits until it is ready, prints one line of JSON and exits.

```json
{"ok": true, "socket": "/Users/researcher/example-review/.keraia/run/server.sock", "instance": "01KD50V1C00000000000000001", "pid": 4242, "head": "2.53afc325b1144751"}
```

```json
{"ok": false, "error": {"code": "ledger_torn", "message": "The last line of the ledger is incomplete.", "details": {"line": 812, "tailBytes": 212}}}
```

Exit code 0 goes with `ok: true`, 1 with `ok: false`. A server that already runs is a success.

| Launcher code | Meaning | What a client offers |
|---|---|---|
| `locked` | A command such as `keraia-kernel ledger recover` holds the project | Wait and try again |
| `locked_by_other_host` | The lock names another computer | Explain; never remove the lock |
| `ledger_missing` | No ledger here | `keraia init` |
| `ledger_torn` | The last line is incomplete, usually after a power cut. Nothing that was confirmed is lost | Show the recovery command; run it only after a clear yes |
| `ledger_truncated` | Confirmed events are missing at the end, after a power cut or an incomplete copy | Restore from a backup. Otherwise the recovery command can accept the loss: say how many events are gone, and run it only after a clear yes |
| `ledger_corrupt`, `ledger_head_mismatch` | The chain is broken, or its head file belongs to another ledger | Restore from a backup; no repair exists |
| `ledger_too_new` | Written by a newer version | Update Keraia |
| `socket_path_occupied` | Something that is not a stale socket is in the way | Show the path |
| `project_read_only`, `unsupported_volume` | The folder cannot be written, or cannot hold locks | Move the project |
| `unsafe_layout` | A protected folder is a link, or has a second name | Show `details` |

A running server writes `.keraia/run/server.json` (mode 0600) and removes it when it stops:

```json
{
  "pid": 4242,
  "instance": "01KD50V1C00000000000000001",
  "version": "0.1.0",
  "api": {"major": 1, "minor": 0, "stability": "preview"},
  "endpoints": [{"transport": "unix", "path": "/Users/researcher/example-review/.keraia/run/server.sock"}]
}
```

With `--tcp` a second endpoint appears: `{"transport": "tcp", "url": "http://127.0.0.1:4817", "tokenFile": "/Users/researcher/example-review/.keraia/run/token"}`.

**Where the socket lies.** `.keraia/run/server.sock`, unless that absolute path is longer than 103 bytes or the volume cannot hold sockets. Then the server uses a private folder in `$XDG_RUNTIME_DIR` or `$TMPDIR` and names the path here. On macOS `curl` failed from 104 bytes on, and Bun from 160 (*measured*). This is why clients take the path from the file.

**Before trusting it.** The client checks that the folder of the socket belongs to the user and is closed to others, calls `getHealth`, and compares `project.root` with the canonical path of its own project.

**While starting.** The server takes the lock, opens the socket, and only then checks the ledger. Until the check ends, `getHealth` answers with `status.state: "starting"` and progress, and everything else answers `503 starting`. Checking takes about 1.6 s of processor time per 100,000 events (*measured*), which on a busy machine became a minute for a large ledger. A client without progress would call that a hang. If the check fails, the server removes the socket and exits, and the launcher reports the reason.

## 4. Conventions

### 4.1. Requests

- HTTP/1.1, JSON in UTF-8, field names in camelCase. Paths start with `/v1`.
- `X-Keraia-Client: <name>/<version>` is required on **every** request, also on GET, on both transports. A web page cannot send it without a preflight, and preflights are refused unless the origin was allowed at the start (section 10.3).
- `Host` is `localhost` on the socket.
- Request objects are closed. An unknown field is `400 invalid_request`, so a misspelt option cannot be ignored silently.
- Every command has a JSON body and `Content-Type: application/json`. `{}` when there is nothing to say.
- Integers only. Probabilities, scores and prices are decimal strings.
- IDs in requests are ULIDs, slugs, source IDs or hashes. Handles such as `c:7k2mf` are for display. A source ID in a path is percent-encoded once.

### 4.2. Commands

A command is a POST or PATCH. A query is a GET and records nothing.

The server handles a command in this order: read the headers and the body, look up the key, check the preconditions, write and sync, answer. The answer has at least:

```json
{"changed": true, "cursor": "5.365557affbfa27ee", "input": "01MAH224ARSSVS9D12PX2M3QV1", "blockedBy": null}
```

- `changed: false` means the requested state already held. That is a success.
- 201 is for a new session, 202 for work that goes on after the answer (a message for the agent, a job). Both mean that the command itself is durable.

**`Idempotency-Key`** is required. The client makes a new key for each intention of the user, before the first attempt, and keeps it until it has an answer.

| Situation | Answer |
|---|---|
| Known key, same method, path and body | The stored answer, with `Idempotency-Replayed: true` |
| Known key, anything else differs | `422 idempotency_key_reused` |
| The first request still runs | `409 command_in_progress` |
| The first request was refused | The key was not used up; the command is examined again |

A key is remembered as long as the ledger exists. A script can therefore repeat a command days later without doing it twice.

### 4.3. Preconditions

A command names what the person was looking at, and fails when that has changed.

| Command | Precondition | Fails with |
|---|---|---|
| `recordDecisions`, approvals | `version` and `basis` | `decision_conflict` |
| `recordDecisions`, refusals | `version` | `decision_conflict` |
| `signRelease` | `documentHash` and `basis` | `release_stale` |
| `editClaim` | `version` | `version_conflict` |
| `confirmPlan` | the ID of that plan version | `plan_superseded` |
| `createSession` | `continues` | `session_active` |
| `abortTurn` | `turn` | `changed: false` |
| `selectBranch` | `expected` | `branch_changed` |
| `restoreWorkspaceFile` | `expected` | `content_changed` |
| `importLibrary` | `consent` | `consent_changed` |

Approvals (`sign`, `accept_unverified`, `override`, `acknowledge` and the signature under a release) need the basis because they say yes to content. Refusals (`reject`, `retract`, `request_revision`) need only the version: a new verdict does not make a rejection wrong.

The basis covers check results, not the IDs of check events. When a gate asks a registry again and gets the same answer, open screens stay valid.

### 4.4. Reading

- Every projection carries `cursor`, the position it reflects. A page and its `cursor` are taken from one state.
- Lists return `items` and `nextPage`. The page token holds the sort key of the last item, so items that appear meanwhile neither repeat nor hide others. Default 100 items, at most 500.
- `ETag` with `If-None-Match` gives 304 while the ledger has not moved. Fragments and blobs never change: `Cache-Control: private, max-age=31536000, immutable`. Everything else is `no-store`.
- Response objects and enumerations are open. Ignore unknown fields. Treat an unknown value as the weakest one: an unknown label as `unverified`, an unknown state as not finished.

### 4.5. Text

Three kinds, marked `x-keraia-text` in the schema:

| Type | What the server did | What the client must do |
|---|---|---|
| `DisplayText` | Replaced every forbidden code point by U+FFFD, one for one | Clean it again before printing |
| `VerbatimText` | Nothing. Exact passages, quotations, claim lines | Make control and direction characters visible before printing |
| `WorkText` | As `DisplayText`, with the marks of the linter | As `DisplayText`, always in the unverified style |

`x-keraia-origin` says who wrote a text: `model`, `source`, `registry`, `human`, `kernel` or `mixed`. The forbidden set and the glyphs reserved for status marks are in `Capabilities.text`. Offsets count Unicode code points, never bytes or UTF-16 units.

## 5. Operations

Phase 1 is what the first server version must implement. Phase 2 may follow; until then such an operation answers `501 not_implemented` and is missing from `Capabilities.operations`.

"Acts as human" marks commands that count as the will of the person; no automation may send them on its own. Decisions, plans, messages and signatures are recorded with the human as actor. Work that follows from a command, such as an audit or a build, is recorded with the kernel or a model as actor. **Bold** marks approvals: they need a deliberate key press for exactly what is on the screen.

**System**

| Operation | | Phase | What it does | Acts as human | Ledger events |
|---|---|---|---|---|---|
| `getHealth` | `GET /v1/health` | 1 | Is the server there, and is it mine |  |  |
| `getCapabilities` | `GET /v1/capabilities` | 1 | What this server implements, and its limits |  |  |
| `getProject` | `GET /v1/project` | 1 | Starting snapshot of the project |  |  |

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
| `branchSession` | `POST /v1/sessions/{session}/branch` | 2 | Start again from an earlier point | yes | `session.branched`, `session.started`, `context.epoch_started` |
| `decideQuery` | `POST /v1/sessions/{session}/queries/{invocation}` | 2 | Send or refuse a waiting web search query | yes | `session.resumed` (`tool.denied`, `search.performed`) |
| `answerEscalation` | `POST /v1/escalations/{escalation}/answer` | 1 | Answer the agent's question | yes | `escalation.answered`, `input.received`, `session.resumed` |
| `getPlan` | `GET /v1/plans/{plan}` | 1 | One version of a plan |  |  |
| `confirmPlan` | `POST /v1/plans/{plan}/confirm` | 1 | Confirm a plan, with or without edits | **yes** | `plan.confirmed`, `input.received`, `context.epoch_started`, `session.resumed` (`plan.recorded`, `document.created`, `human.decided`) |

**Documents**

| Operation | | Phase | What it does | Acts as human | Ledger events |
|---|---|---|---|---|---|
| `listDocuments` | `GET /v1/documents` | 1 | List documents |  |  |
| `getDocument` | `GET /v1/documents/{document}` | 1 | Structure, labels, audit and output state of a document |  |  |
| `renderDocument` | `GET /v1/documents/{document}/render` | 1 | The document as styled segments |  |  |
| `selectBranch` | `POST /v1/documents/{document}/branch` | 2 | Make another branch the document | yes | (`document.branch_selected`) |
| `startAudit` | `POST /v1/documents/{document}/audit` | 1 | Audit paraphrases that have no current verdict | yes | → `audit.started`, `model.requested`, `model.responded`, `check.recorded`, `probe.recorded`, `audit.completed`, `queue.item_created` |
| `startBuild` | `POST /v1/documents/{document}/build` | 1 | Write a draft to `out/` | yes | → `check.recorded`, `document.built` |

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
| `changeGlossary` | `POST /v1/glossary` | 2 | Add or remove terms that may contain digits | yes | `glossary.updated` (`check.recorded`) |
| `listQueue` | `GET /v1/queue` | 1 | What needs the human, most urgent first |  |  |
| `recordDecisions` | `POST /v1/human/decisions` | 1 | Decide on claims or acknowledge an obligation | **yes** | `human.decided` (`claim.retracted`, `input.received`, `session.resumed`, `queue.item_created`) |

**Release**

| Operation | | Phase | What it does | Acts as human | Ledger events |
|---|---|---|---|---|---|
| `startRelease` | `POST /v1/releases` | 1 | Run the release gate | yes | → `audit.started`, `model.requested`, `model.responded`, `check.recorded`, `probe.recorded`, `audit.completed`, `release.sampled`, `document.built`, `release.gated`, `queue.item_created` |
| `getRelease` | `GET /v1/releases/{release}` | 1 | Obligations, statement and report of a release |  |  |
| `signRelease` | `POST /v1/releases/{release}/sign` | 1 | Sign | **yes** | `release.signed` → `check.recorded`, `document.built`, `bundle.exported` |
| `exportBundle` | `POST /v1/bundles` | 1 | Export a bundle | yes | → `bundle.exported` |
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

Answers with auditor verdicts or probe results, for the person only: `streamEvents`, `listLedgerEvents`, `getDocument`, `renderDocument`, `listClaims`, `getClaim`, `listQueue`, `getRelease`, `getJob`.

Events in the last column are recorded always, or depending on the state (in parentheses), or later by the job (after the arrow).

## 6. Flows

The exchanges are taken from [examples/](examples/README.md) and shortened. Fields are left out without a mark; the recorded files are complete. Common headers are omitted.

### 6.1. From the first run to a signed release

**Connect.** Run the launcher, then:

```http
GET /v1/health

HTTP/1.1 200

{
  "status": {"state": "ready"},
  "version": "0.1.0",
  "api": {"major": 1, "minor": 0, "stability": "preview"},
  "instance": "01MAH21YM0TY8420QKMC5D2YF7",
  "project": {
    "project": "01MAH21YM3WD3601EQQMDSD2CZ",
    "name": "example-review",
    "root": "/Users/researcher/example-review"
  },
  "ledger": {"events": 3, "bytes": 2262, "format": "keraia/ledger@1", "durability": "os"}
}
```

Read `getCapabilities` once per `instance` and `getProject` for the frame of the screen. Then open the stream with the `cursor` of the project. Nothing can be lost between the two, because the stream starts exactly where the snapshot ends.

```http
GET /v1/project

HTTP/1.1 200

{
  "name": "example-review",
  "cursor": "2.53afc325b1144751",
  "documents": 0,
  "sessions": [],
  "queue": {"open": 0, "urgent": 0}
}
```

**Start a session.** The slug is reserved now; the document exists after its first plan is confirmed.

```http
POST /v1/sessions
Idempotency-Key: 01MAH2248Y0MF0A81B321C81T7

{"document": "retrieval-grounding"}

HTTP/1.1 201

{
  "changed": true,
  "cursor": "4.c50e5c575e1021ef",
  "session": {"session": "01MAH2248YPWPY5N7E7KBDGKA4", "document": "retrieval-grounding", "state": "idle"}
}
```

**Ask.** The answer says that the message is recorded, not that the agent has read it.

```http
POST /v1/sessions/01MAH2248YPWPY5N7E7KBDGKA4/input
Idempotency-Key: 01MAH224ANEZADJZMA7JSKDDTS

{"text": "How does retrieval grounding affect unsupported statements in question answering?", "mode": "queue"}

HTTP/1.1 202

{"changed": true, "cursor": "5.365557affbfa27ee", "input": "01MAH224ARSSVS9D12PX2M3QV1", "blockedBy": null}
```

The stream shows a `session` frame with `state: "running"`, then `delta` frames, then the events `plan.recorded` and `session.paused`.

**Confirm the plan.** Whatever blocks a session is in `awaiting`:

```http
GET /v1/sessions/01MAH2248YPWPY5N7E7KBDGKA4

HTTP/1.1 200

{
  "state": "paused",
  "pausedFor": "plan_confirmation",
  "awaiting": {"kind": "plan", "plan": "01MAH224X0E83GXVV94N60VSRM"},
  "steps": {"used": 1, "limit": 200}
}
```

Show the plan (`getPlan`) with its fields open for editing. `{}` confirms it as it is. Here the human narrows the years:

```http
POST /v1/plans/01MAH224X0E83GXVV94N60VSRM/confirm
Idempotency-Key: 01MAH22DSCJ1KDSTQXC0PJW7E1

{
  "scope": {"registries": ["openalex", "crossref"], "yearFrom": 2022, "include": ["question answering"], "exclude": []}
}

HTTP/1.1 200

{
  "changed": true,
  "cursor": "18.559cf4d52e48929f",
  "plan": {
    "plan": "01MAH22DSCQSSC3K9H0GZM8BXD",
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

The edited plan is a new version by the human with a new ID. To decline, tell the agent what to change with `sendInput`; the question stays open until a plan is confirmed.

**Watch.** The agent searches, reads and writes. Each step is a `tool.called` and a `tool.completed`; what it produced is in `refs`. New claims appear with `affected`. Nobody needs to poll.

**Review.** After `submit` the auditor runs as a job. Its verdicts and the inference that no model may approve land in the queue:

```http
GET /v1/queue?document=retrieval-grounding

HTTP/1.1 200

{"total": 2, "counts": [{"kind": "inference", "count": 1}, {"kind": "auditor_rejected", "count": 1}]}
```

Each item has the claim, its status vector and `allowedActions`. The passage behind it comes from `getFragment`. The human sends a claim back:

```http
POST /v1/human/decisions
Idempotency-Key: 01MAH236YQ1GHN6QKABHFS6Y69

{
  "decisions": [
    {
      "decision": "request_revision",
      "claim": "01MAH22NJVSA07WBBVSF9F7D56",
      "version": 1,
      "item": "01MAH22S55NRS251GCVTJ4J5D0",
      "comment": "The passage is about long answers, not long questions."
    }
  ]
}

HTTP/1.1 200

{
  "changed": true,
  "cursor": "118.4e2d02079669e79d",
  "results": [
    {
      "event": "01MAH236YTW5KCHJXVDXWCJ4NC",
      "decision": "request_revision",
      "claim": "01MAH22NJVSA07WBBVSF9F7D56",
      "version": 1,
      "label": "rejected",
      "by": "M"
    }
  ]
}
```

The comment stays in the ledger. The agent learns only that the human wants a revision, because a comment could carry what the auditor said.

**Sign an inference.** An approval returns the `basis` that came with the claim:

```http
POST /v1/human/decisions
Idempotency-Key: 01MAH23P34C2956FGWH38WP9YW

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

HTTP/1.1 200

{
  "changed": true,
  "cursor": "154.d8c6e57aba474cb2",
  "results": [
    {
      "event": "01MAH23P37CA0BTFNMC64G48X9",
      "decision": "sign",
      "claim": "01MAH22NJVWB3Z1A0FVAQ249FD",
      "version": 1,
      "label": "verified",
      "by": "H"
    }
  ]
}
```

**Run the gate.** A job of minutes: it audits what has no current verdict, asks the registries about retractions again, draws a random sample and builds twice.

```http
POST /v1/releases
Idempotency-Key: 01MAH23T09VJYYEPA2JN9TT62N

{"document": "retrieval-grounding"}

HTTP/1.1 202

{
  "changed": true,
  "cursor": "154.d8c6e57aba474cb2",
  "release": "01MAH23T09RZ520JT9PJDZCMPB",
  "job": {
    "job": "01MAH23T09PJT66P09DZEKVR4D",
    "kind": "release_gate",
    "state": "running",
    "progress": {"phase": "asking registries about retractions", "done": 0, "total": 2}
  }
}
```

```http
GET /v1/releases/01MAH23T09RZ520JT9PJDZCMPB

HTTP/1.1 200

{
  "state": "blocked",
  "obligations": [
    {
      "code": "sample_unreviewed",
      "claim": {"claim": "01MAH22NJVN2F4PK6YG5NMFMNB", "version": 1},
      "resolve": "decide"
    },
    {
      "code": "sample_unreviewed",
      "claim": {"claim": "01MAH22NJVSA07WBBVSF9F7D56", "version": 2},
      "resolve": "decide"
    }
  ],
  "sample": {
    "population": 2,
    "claims": [
      {"claim": "01MAH22NJVN2F4PK6YG5NMFMNB", "version": 1},
      {"claim": "01MAH22NJVSA07WBBVSF9F7D56", "version": 2}
    ],
    "reviewed": 0,
    "errors": 0
  }
}
```

The sample is in the queue as `kind: "sample"`. After it is reviewed, start the gate again. The document has not changed, so the release keeps its ID and its sample.

**Sign.** The screen shows the whole statement: authorial sentences, accepted unverified claims, overrides, removed claims, web sources. The person types the first eight digits of the document hash. The client compares them and sends the full values:

```http
POST /v1/releases/01MAH23T09RZ520JT9PJDZCMPB/sign
Idempotency-Key: 01MAH25C52S72HVB108E40MS6K

{
  "documentHash": "sha256:8ea12fd382cac58b3d6e44d736db57113d4b24fdaa634d8a7de594d0ac2f5da9",
  "basis": "sha256:5045fbc2fd5b3fab49e5ee32ae096eb9ff18b312c3964583f6114891d0e1442e"
}

HTTP/1.1 200

{
  "changed": true,
  "cursor": "168.10af1f1cdf3b1b87",
  "release": {
    "release": "01MAH23T09RZ520JT9PJDZCMPB",
    "state": "signed",
    "documentHash": "sha256:8ea12fd382cac58b3d6e44d736db57113d4b24fdaa634d8a7de594d0ac2f5da9",
    "gatedAt": "2026-12-23T09:01:32.115Z",
    "signedAt": "2026-12-23T09:01:52.165Z"
  },
  "job": {"job": "01MAH25C57QW8XV9K2Q1HKNDN7", "kind": "release_finish", "state": "running"}
}
```

The signature is durable now. The job builds the clean text and writes the bundle. If the server dies here, it repeats the job after the restart, because the signature already covers those bytes.

```http
GET /v1/jobs/01MAH25C57QW8XV9K2Q1HKNDN7

HTTP/1.1 200

{
  "kind": "release_finish",
  "state": "succeeded",
  "result": {
    "bundle": {
      "file": "bundles/retrieval-grounding-8ea12f.keraia-bundle.zip",
      "sha256": "sha256:1e6ed65d77d6364eeaed5a745ba5c4985ae2b700dd85d7cf7f027bdf294a33fc",
      "profile": "release"
    }
  }
}
```

### 6.2. The connection breaks, or the server restarts

1. The stream ends, or nothing arrives for 45 seconds. The client keeps showing what it has, marked as offline, and blocks commands.
2. It waits a random time between 0 and a ceiling that starts at 250 ms and doubles up to 10 s. After `bye` it starts with the first wait, too.
3. It opens `streamEvents` with the cursor of the last ledger frame it has applied. Everything missed comes first, then `caught_up`.
4. It compares `hello.instance` with the one it knew. If it differs, live text and job progress are void: read `getCapabilities`, `listJobs` and the open session again.
5. It takes open questions from `getSession`, never from replayed events.

If the socket does not answer at all, the client runs the launcher again. A refused connection does not prove that the server is gone: a server busy for a moment also refuses. Only the launcher can tell, because it looks at the lock.

After a crash the server closes what was interrupted before it serves requests. Tool calls end as `interrupted`, model calls as aborted, and a session that was running is `paused` with `pausedFor: "restart"`. It goes on when the human says so: `resumeSession` or a message. Sessions do not start spending money by themselves.

If the answer is `409 history_diverged` or `cursor_ahead`, the ledger is not the one the client followed. The client drops everything it holds, starts again from `getProject`, and tells the human, because this happens only after somebody restored or replaced the ledger, or accepted the loss of events after a power cut. In the last case `ledger.recovered` has a field `lost` that says which numbers were used before.

### 6.3. The claim changed while the human was reading

The person looks at an inference. Meanwhile an audit finishes, and one of its premises becomes verified. The screen is out of date, although the sentence itself is the same:

```http
POST /v1/human/decisions
Idempotency-Key: 01MAH23AAWDEXDZBTCWPBBPV98

{
  "decisions": [
    {
      "decision": "sign",
      "claim": "01MAH22NJVWB3Z1A0FVAQ249FD",
      "version": 1,
      "basis": "sha256:c7d2cfca6428b4c807f0387bed0803524c4c584bf3eeb1da1239887fe401fb10",
      "item": "01MAH22S50C7AXAB7YWT9KASR1"
    }
  ]
}

HTTP/1.1 409

{
  "error": {
    "code": "decision_conflict",
    "message": "Nothing was recorded: one decision no longer matches what was shown.",
    "applied": "no",
    "requestId": "01MAH23A9M27BE4JPQHPH0RZ4H",
    "details": {
      "conflicts": [
        {
          "index": 0,
          "code": "basis_changed",
          "current": {
            "claim": "01MAH22NJVWB3Z1A0FVAQ249FD",
            "version": 1,
            "handle": "c:bvsww",
            "kind": "inference",
            "state": "active",
            "label": "unverified",
            "flags": [],
            "basis": "sha256:b11fec48344fd87cbce79e7024b64e9a8f5320d5399ecd11c998830cf263ed46"
          }
        }
      ]
    }
  }
}
```

Nothing was recorded. The client shows the claim as it is now, marks what is different, and waits for a new key press. It must not send the decision again with the new basis by itself: that would approve something nobody has seen.

Several decisions in one request are atomic. If one no longer matches, none is recorded, and `conflicts` names every index that failed. The client removes those, shows them, and lets the person send the rest again. `already_decided` comes with the decision in force; to change it, name its `event` in `replaces`.

### 6.4. Too much at once

The server has a fixed number of slots for requests (section 8.2). When they are full, it answers at once instead of queueing without end:

```http
POST /v1/sessions/01MAH2248YPWPY5N7E7KBDGKA4/input
Idempotency-Key: 01MAH26GV1272Y2C1Y1D4F0HBJ

{"text": "Add one more study.", "mode": "queue"}

HTTP/1.1 503
Retry-After: 1

{
  "error": {
    "code": "overloaded",
    "message": "Too many requests are waiting. Nothing was recorded.",
    "applied": "no",
    "requestId": "01MAH26GSSK380FXQJ9QJSYJAA",
    "retryAfterMs": 1000
  }
}
```

`applied: "no"` allows a repetition without risk. The client waits `retryAfterMs` plus a random part, uses the same key, and gives up after a few attempts with a message.

Some operations have slots of their own, so that a person can always stop and decide: `getHealth`, `abortTurn`, `recordDecisions`, `signRelease`, `answerEscalation`, `confirmPlan`, `cancelJob`.

A provider or a registry that is slow is a different matter. The API stays fast, no request fails, and the reason is visible: `waiting` in the `session` frame and in jobs, and `upstreams` in the `status` frame. An HTTP 429 of this API always means a limit of this server.

### 6.5. The answer to a command is lost

The client sent a message and the connection broke before the answer. It cannot know whether the message was recorded. It sends the same request again, same key and same body, after a restart of the server as well:

```http
POST /v1/sessions/01MAH2248YPWPY5N7E7KBDGKA4/input
Idempotency-Key: 01MAH224ANEZADJZMA7JSKDDTS

{"text": "How does retrieval grounding affect unsupported statements in question answering?", "mode": "queue"}

HTTP/1.1 202
Idempotency-Replayed: true

{"changed": true, "cursor": "5.365557affbfa27ee", "input": "01MAH224ARSSVS9D12PX2M3QV1", "blockedBy": null}
```

There is one message in the ledger. The same rule covers `503 outcome_unknown`, which the server sends when a write failed halfway:

```http
POST /v1/sessions/01MAH2248YPWPY5N7E7KBDGKA4/input
Idempotency-Key: 01MAH26GXHDZ3EF4TAD25BT003

{"text": "Add one more study.", "mode": "queue"}

HTTP/1.1 503
Retry-After: 2

{
  "error": {
    "code": "outcome_unknown",
    "message": "Writing to the ledger failed. The command may have been recorded.",
    "applied": "unknown",
    "requestId": "01MAH26GW9NQ96FCQA1VHSWQCJ",
    "retryAfterMs": 2000
  }
}
```

A client that is closed while a command is open loses the key with it. On the next start it reads the state and shows it; it does not repeat commands from memory.

### 6.6. Consent before anything leaves the machine

Importing a library identifies papers by DOI or title, which tells a registry what the person reads. The first import therefore stays local. Its result lists what would be sent, to whom, and a hash of that list. After the person agreed to this list, the client repeats the command with `consent` set to the hash. If files changed meanwhile, the answer is `409 consent_changed`, and the new list has to be shown. The consent is recorded as `human.decided`.

`checkBibliography` has the same choice in one field, `consentOnline`, because there the person picks one file and sees what is in it.

## 7. Jobs

A job is a resource, not a ledger entity. What it achieves is in the ledger; the job tells how far it is.

| State | Meaning |
|---|---|
| `queued`, `running` | `progress` has a phase and counts; `waiting` says what it waits for |
| `succeeded` | `result` has one field, named by the kind |
| `failed` | `error` says why |
| `cancelled` | Somebody asked for it |
| `interrupted` | The server stopped while it ran |

- **Starting twice.** An equal job that runs already is returned with `changed: false`. A job of the same kind with other parameters is `409 job_conflict`.
- **Continuing.** There is no resume. Send the command again: verdicts, snapshots and samples are in the ledger and are not made again.
- **Cancelling** is a request. The job stops at the next safe point, and what it recorded stays. A cancelled audit ends with `audit.completed` and `outcome: "aborted"`.
- **Restart.** Jobs are not started again by themselves, except `release_finish`, which completes a signature. Others would spend money without anybody asking.
- **Keeping.** The server remembers running jobs and the last 200 finished ones for the life of the process, and interrupted ones after a restart. The lasting outcome is in `getDocument`, `getRelease` and the ledger.
- `job` frames carry the state without `result`; read that with `getJob`.
- An audit counts claims and probes together, and nothing shows which is which while it runs.

## 8. Limits, budgets and load

Measured figures come from throwaway programs on one machine: Apple M2 Pro, 10 cores, 16 GB, macOS 27.0.1, Bun 1.4.4. Other work kept the load average between 35 and 780, so elapsed times are pessimistic and scatter; processor times are steadier. They show orders of magnitude, not promises. Nothing here was measured on Linux.

### 8.1. What the machine can do

| What | Result (*measured*) |
|---|---|
| Append 700 bytes and call `fsyncSync` in Bun | 0.03 to 0.04 ms median. This does not reach the disk, see 8.4 |
| The same with `F_FULLFSYNC` | 2.1 to 3.0 ms median, 5 to 15 ms at p99 |
| Events per second with `F_FULLFSYNC`, by events per sync | 1: about 400. 16: about 6,000. 64: about 24,000. 256: about 90,000 |
| Check a ledger line: parse, canonical form, hash, chain | 14 to 17 µs of processor time per event |
| All events in memory as objects | 105 MB of heap at 10^5 events, 1,043 MB at 10^6 |
| Projections and a line index only | 72 MB of heap at 10^6 events |
| Page of 200 raw events by line index | 0.24 to 0.55 ms median, up to 3.4 ms at p99 |
| Page of 50 claims from a projection | up to 0.17 ms median, 1.1 ms at p99, the same from 10^4 to 10^6 events |
| Commit to frame at 200 events per second, 1 / 8 / 32 clients | p50 0.09 / 0.11 / 0.25 ms, p99 1.35 / 2.76 / 8.14 ms, below 4% of a core |
| One stalled client next to four healthy ones at 1,000 events per second | healthy p99 1.61 ms, memory flat |
| Replay from the file | about 4 µs of processor time and 423 bytes per frame; 50,000 events in 0.4 to 0.75 s |
| 32 clients replaying 10,000 events each | 3.7 to 5.5 s in all. Median of other requests meanwhile: 1.2 to 2.1 ms with 4 replays at a time, 5.5 to 8.2 ms with 32 |
| Blob of 50 MB over the socket | 71 to 148 MB/s; ranges of 64 KiB in 0.26 to 0.66 ms |
| Render of 200 / 1,000 claims | 95 / 476 KiB; `basis` of all: 1.8 / 12 ms |

### 8.2. Limits

`Capabilities.limits` has the values a client needs. Do not write them into a client. Except where noted they are *estimated* from the figures above and from what one person does.

| Limit | Value | When it is reached |
|---|---|---|
| Request body | 1 MiB; 4 MiB for `checkBibliography` | `413 payload_too_large` |
| Message to the agent | 256 KiB | `413 payload_too_large` |
| Page | 100 by default, 500 at most | `400 invalid_request` |
| Page of raw ledger events | also at most 4 MiB | the page ends early, `more: true` |
| Decisions in one request | 200 | `400 invalid_request` |
| Requests at the same time | 64, and 8 more for reserved operations | `503 overloaded` |
| Time for a query | 10 s | `503 overloaded` |
| Time for a commit | 10 s | `503 outcome_unknown` |
| Streams | 32 | `429 too_many_streams` |
| Replays at the same time | 4 (from the measurement above) | the stream waits; `hello` arrives at once |
| Frame | 64 KiB; long texts are cut and marked `truncated` | the rest is in the blob |
| Shared buffer for recent frames | 4,096 frames | a slower client is served from the ledger |
| Connection that accepts no bytes | 60 s | it is closed |
| Heartbeat | every 15 s; a client gives up after 45 s | reconnect |
| Text deltas | joined for 50 ms or 4 KiB | none |
| Running sessions | 4 | others wait: `waiting.on: "slot"` |
| Messages the agent has not read | 32 per session | `429 input_queue_full` |
| Jobs | 2 running, 32 queued | `429 too_many_jobs` |
| Conversation text in a list | 64 KiB per entry | `truncated`, the rest in `blob` |

`429` means a countable limit that the client can lower by closing or waiting for something. `503 overloaded` means the server as a whole is busy. Both carry `Retry-After` and `retryAfterMs`.

### 8.3. Budgets

Targets for the load test of the server, at a ledger of 100,000 events, on a machine that is otherwise idle. All *estimated*; the measurements above leave room.

| What | Target |
|---|---|
| Query, p95 | 20 ms; 50 ms at 10^6 events |
| Command that writes, p95 | 25 ms, of which up to 6 ms are the sync |
| Commit to frame with 8 clients, p95 | 20 ms |
| `getHealth`, also under load, p95 | 5 ms |
| `abortTurn` until the model call is cut, p95 | 100 ms |
| Start | 3 s at 10^5 events, 25 s at 10^6 |
| Memory of the server, without workers | 256 MB at 10^5 events, 512 MB at 10^6 |

**Load test.** A ledger of 100,000 synthetic events. Eight clients follow the stream, one more stops reading. The writer adds 200 events per second for 60 seconds, then 5,000 at once. Meanwhile 20 queries per second in the mix of the document and queue screens, one decision per second, two jobs. Then all clients drop and return at the same moment. It passes when every healthy client has seen every `seq` exactly once and in order, the budgets hold, the stalled client has cost no more than 1 MiB, and memory returns to within 20% of its start.

### 8.4. The ledger: growth, sync, memory

**Growth.** A line has about 700 bytes (*measured* on synthetic data). One section with its searches, readings, checks and audits takes about 2,500 to 3,000 events and 2 MB (*estimated*). So 10^5 events are a few dozen sections, a large review. 10^6 is ten of those in one project, the most this design plans for.

**Memory.** At 10^6 events, holding every event as an object takes more than a gigabyte. The server keeps projections and an index of line offsets, and reads old events from the file.

**Sync.** Bun's `fsyncSync` on macOS hands the data to the drive but does not make the drive write it. A power cut can then take the last events, although clients have seen them. The fix is `F_FULLFSYNC`, called through `bun:ffi` and passed to the ledger as its `sync`; the figures above were measured that way. Until the server does so, `health.ledger.durability` is `os` and `status.warnings` has `durability_os`. With it the value is `device`.

**Batching.** Commands that arrive while a sync runs share the next one. This needs no timer and no delay for a single user, and carries thousands of events per second under load. Every command is answered after the sync that covers it. When a sync fails, every command of that batch gets `outcome_unknown`, nothing is published, and the server becomes `read_only`: after a failed sync the state of the file is unknown, and trying again could report success for lost data.

### 8.5. Slow clients and storms

Frames are encoded once and shared. A connection holds a position, not a queue of its own. When it falls out of the shared buffer, the server goes on from the ledger file and joins the live stream again; the client notices nothing except a second `caught_up`. A client that reads slowly gets no `delta` and `progress` frames, which are never needed. Only a connection that takes no bytes for 60 seconds is closed.

The design specification closes the connection after 4,096 frames instead. A burst of 20,000 events overran that and threw out healthy clients too (*measured*).

After a restart all clients return at once. The random wait of section 6.2 spreads them, four replays run at a time, and `hello` comes immediately, so that nobody gives up and makes it worse.

### 8.6. Providers and registries

Each provider and each registry has its own limit for simultaneous calls. A 429 from outside pauses all calls to that address until the time it names, or with doubling random waits, for all roles together. The generator goes before the checker, and the checker before the auditor. Nothing is skipped to save time: a check that could not run is `pending` or `inconclusive`, never `pass`.

## 9. Errors

One format for all. Only the runtime, which refuses some requests before the server sees them, may answer without a body, for example with 413.

```json
{
  "error": {
    "code": "history_diverged",
    "message": "This ledger has another event at that position.",
    "applied": "no",
    "requestId": "01MAH26GXHKJ1BXR1HVPDHT1DX",
    "details": {"head": "170.dbe777b27a077d83"}
  }
}
```

`message` is one English sentence for a person. It contains no text from models, sources or files, and is not for parsing. `code` is for programs; an unknown code is handled by its status. `requestId` finds the entry in the log of the server.

| Status | Code | Meaning | What the client does | `details` |
|---|---|---|---|---|
| 400 | `invalid_request` | The body, a parameter or a path does not match the contract: bad JSON, unknown field, duplicate key, wrong type | A bug in the client. Show `message`, log `details.fields` | `fields` |
| 400 | `invalid_cursor` | `after` or `Last-Event-ID` is missing or has the wrong form | A bug in the client. Load the snapshot and open the stream with its cursor |  |
| 400 | `idempotency_key_invalid` | The key is missing or malformed | A bug in the client |  |
| 401 | `token_required` | TCP only: no token, or a wrong one | Read the token file again once; it changes with every start |  |
| 403 | `client_header_required` | `X-Keraia-Client` is missing | A bug in the client |  |
| 403 | `origin_refused` | The request comes from a web page of another origin | Nothing to do for a terminal client |  |
| 403 | `blob_not_served` | The bytes exist, but their kind is never served: raw model traffic, raw registry answers | Do not offer the link |  |
| 404 | `not_found` | No such object in this project | Drop the reference and read the list again |  |
| 404 | `blob_missing` | The ledger names the bytes, the file is gone | Say so; `keraia-kernel verify` tells what else is affected |  |
| 405 | `method_not_allowed` | The path exists, the method does not. Also the answer to `OPTIONS`, unless the origin is allowed | A bug in the client |  |
| 409 | `command_in_progress` | The first request with this key is still running | Wait `retryAfterMs`, send the same request again |  |
| 409 | `history_diverged` | The ledger has another event at the position of the cursor: it was restored or replaced | Drop everything held in memory, load the snapshot, open a new stream. Tell the human | `head` |
| 409 | `cursor_ahead` | The cursor lies beyond the end of the ledger | As `history_diverged` | `head` |
| 409 | `version_conflict` | The claim has a newer version | Show the new version; never apply the edit by itself | `current` |
| 409 | `decision_conflict` | At least one decision no longer matches what was shown. Nothing was recorded | Section 6.3 | `conflicts` |
| 409 | `claim_not_active` | The claim was retracted meanwhile | Read it again, close the form | `current` |
| 409 | `plan_superseded` | A newer version of the plan exists | Show `details.plan` | `plan` |
| 409 | `plan_already_confirmed` | Somebody confirmed first | Show the plan in force; not an error for the human |  |
| 409 | `slug_taken` | Another document has this slug | Ask for another one |  |
| 409 | `session_active` | The document already has a live session | Open `details.session`, or name it in `continues` after asking | `session` |
| 409 | `session_ended` | The session accepts nothing more | Offer a new session with `continues` |  |
| 409 | `session_busy` | The session is in a state that forbids this: it runs, or it waits for an answer | Show the state | `session` |
| 409 | `already_answered` | The question was answered, perhaps by another client | Show `details.answer` | `answer` |
| 409 | `branch_changed` | Another branch became active | Read the document again and ask again | `branch` |
| 409 | `content_changed` | The file differs from what the client saw | Read the history again | `sha256` |
| 409 | `workspace_busy` | A shell command is running; `work/` is locked | Wait for `exec.completed` |  |
| 409 | `output_modified` | Files under `out/` were changed by hand after the last build | Show `details.files`; overwrite only after a clear yes, with `replaceModified` | `files` |
| 409 | `nothing_submitted` | There is nothing to audit or release yet | Say so |  |
| 409 | `release_not_ready` | The gate has not passed | Show the obligations |  |
| 409 | `release_stale` | Something the signature covers has changed since the gate | Run the gate again | `staleReason` |
| 409 | `release_already_signed` | The release is signed | Read it again |  |
| 409 | `consent_changed` | The list of what would be sent differs from the one that was shown | Show the new list, ask again | `consent` |
| 409 | `job_conflict` | A job of this kind runs with other parameters, or this job cannot be cancelled | Show the running job | `job` |
| 413 | `payload_too_large` | The body exceeds the limit. The runtime may answer 413 without a body | Shorten the text | `limit` |
| 415 | `unsupported_media_type` | The body is not `application/json` in UTF-8 | A bug in the client |  |
| 416 | `range_not_satisfiable` | The range lies outside the content | Read `Content-Range`, correct it |  |
| 421 | `bad_host` | `Host` is not one of the names of this server | Use the endpoint from `server.json` |  |
| 422 | `idempotency_key_reused` | The key belongs to a request with another body | A bug in the client: one key per intention |  |
| 422 | `claim_checks_failed` | The edited text fails a binding check. Nothing was recorded | Keep the text in the editor, show `details.problems` | `problems` |
| 422 | `decision_not_allowed` | The rules forbid this decision here, for example signing a rejected claim | Read `allowedActions` again |  |
| 422 | `single_decision_required` | This kind of decision goes one per request | Send one at a time, each after its own key press | `decision` |
| 422 | `not_branchable` | The event is not a point where a session can split | Choose a finished turn |  |
| 422 | `not_configured` | A role, a folder or a service is missing in the configuration | Name `details.setting` | `setting` |
| 422 | `path_refused` | The path leaves the allowed folder or names no regular file | Say so |  |
| 429 | `too_many_streams` | All stream slots are taken | Wait, close a stream of your own | `limit` |
| 429 | `too_many_jobs` | The job queue is full | Offer to retry; do not loop | `limit` |
| 429 | `input_queue_full` | Too many messages are waiting for the agent | Wait until it has read some | `limit` |
| 500 | `internal` | A fault in the server. The log has the `requestId` | Queries: retry once. Commands: repeat with the same key |  |
| 500 | `blob_corrupt` | The stored bytes do not match their hash | Do not show them as evidence. Suggest `keraia-kernel verify` |  |
| 501 | `not_implemented` | The operation is in the contract, not in this server | Hide the feature; ask `getCapabilities` first |  |
| 503 | `starting` | The ledger is being checked | Show progress, poll `getHealth` | `done`, `total` |
| 503 | `stopping` | The server is going down | Section 6.2 |  |
| 503 | `read_only` | The ledger cannot be written any more: full disk, failed sync, lost lock | Keep showing; block commands; show the reason from `status` |  |
| 503 | `overloaded` | Too many requests wait. This one was not started | Wait `retryAfterMs` with jitter, then retry |  |
| 503 | `outcome_unknown` | Writing failed or took too long. The command may have been recorded | Section 6.5: same key, same body |  |

Two codes for a body that is not accepted: 400 when the shape is wrong and any server would refuse it, 422 when the shape is right and the rules of the kernel say no.

## 10. Security

### 10.1. What is protected, and from whom

The server runs as the user and trusts processes of the same user as much as the user's shell does. It defends against other accounts on the machine, web pages in the user's browser, the agent and the commands it runs in the sandbox, and hostile text from papers, web pages, registries and models. It does not defend against malware with the rights of the user: that could edit the ledger directly, which the hash chain, the signature and the exported bundle make visible, not impossible.

### 10.2. The Unix socket

- The folder has mode 0700 and the socket 0600. The server sets its umask before it binds; with the usual one the socket came out as 0755 (*measured*).
- A stale socket file is removed only after the lock is held and a connection to it was refused.
- The sandbox profile of the agent's shell must deny the folder `.keraia/`, the socket and local TCP ports.
- The rules for headers apply here as well, because people forward sockets to ports.

### 10.3. TCP

Off by default. `--tcp <port>` binds `127.0.0.1` only. There is no option for other addresses.

Every request passes these checks in this order, `getHealth` included:

1. `Host` is exactly `127.0.0.1:<port>` or `localhost:<port>`, otherwise `421 bad_host`. This stops DNS rebinding.
2. `Origin`, if present, is in the list given at the start with `--allow-origin`, otherwise `403 origin_refused`. The list is empty by default. `Sec-Fetch-Site: cross-site` is refused too.
3. `X-Keraia-Client` is present, otherwise `403 client_header_required`.
4. `Authorization: Bearer <token>` matches, otherwise `401 token_required`. The server makes a random token of 256 bits at each start and writes it to `.keraia/run/token` with mode 0600.

The product decision says "no authentication", and for the socket there is none. A TCP port is open to every account and every container on the machine that shares the network, and nothing tells the server who calls. The token gives it the protection the socket has through file permissions. The user never sees it.

Answers carry `X-Content-Type-Options: nosniff`, `Content-Security-Policy: sandbox; default-src 'none'`, `Cross-Origin-Resource-Policy: same-origin`, `Referrer-Policy: no-referrer`. There are no CORS headers unless an origin is allowed.

### 10.4. Hostile text

Escape sequences in a terminal can move the cursor, change colours, write to the clipboard or rewrite lines above. A paper could draw a green check mark next to a false claim. Three layers prevent it: the server cleans `DisplayText`, status marks come only as segments the kernel made, and the client cleans everything again before printing. The client must not trust the first layer, since `VerbatimText` passes it unchanged.

Raw bytes come only from `getBlob`, always as `application/octet-stream`. An HTML page saved as a source must never run in the origin of the API.

### 10.5. Paths

Requests name files relative to the project. A path is refused if it is absolute, contains `..`, an empty part, a backslash, a control character or a colon in its first part, or if the file it reaches is not a regular file below the allowed folder. Restoring writes only below `work/`, verifying reads only files directly below `bundles/`. No operation takes an absolute path or runs a command.

### 10.6. What a compromised client could do

Whoever can speak to the socket is the human, as far as the server can tell.

| It can | It cannot |
|---|---|
| Read everything in the project, including passages of papers | Read keys, provider addresses or other private settings |
| Sign, accept, override, release | Do so without a trace: each act is an event with time and content hash |
| Spend money by starting sessions and audits | Make a failed deterministic check pass, or accept a claim with a failed binding check |
| Tell the agent anything, including what the auditor said | Change or remove an event that is recorded |
| Write old versions back into `work/`, build into `out/` | Run commands, write elsewhere, or choose what is executed |

The last risk of the third row is why clients never put an answer marked `x-keraia-exposes` into a message.

### 10.7. Which operations are the human acting

`x-keraia-acts-as: human` in the contract. The server takes the identity from the account its process runs under, not from the request and not from an environment variable. No request has a field for an actor, a time or an automatic mode, except `autoConfirmPlan`, which removes the human from the record instead of adding one.

A client must ask for a deliberate key press for each operation marked `x-keraia-approval`, and must not offer "sign all". The contract has no request that means it.

## 11. Versions

- The path has the major version. `Health.api` has `major`, `minor` and `stability`. While `stability` is `preview`, a minor version may break; the reference for the first server is this version.
- After that, within a major version only additions: operations, optional request fields, response fields, enumeration values, event types, frame names. Clients must tolerate all of them (section 4.4).
- Removing something takes a new major version. Before that the operation is listed in `Capabilities.deprecated` with its replacement, and its answers carry `Deprecation` and `Sunset` headers for at least two minor versions.
- `Capabilities.operations` says what a server has. A client asks it instead of comparing versions.
- A client with a higher `major` than the server, or the other way round, says so and stops. Server and terminal client are shipped together, so this happens only when an old server is still running: offer to restart it.
- The format of the ledger has its own version (`health.ledger.format`) and changes independently.

## 12. Room to grow

None of this is built now. The list shows that the contract does not stand in the way.

| Later | What makes it possible today |
|---|---|
| A web client | The same HTTP over TCP. `renderDocument` has a `view` parameter. It needs its own cleaning rules for HTML |
| Many projects on one host | One process per project stays. A gateway maps `/p/<project>/v1/…` to sockets. Clients treat the base URL as opaque, and no response contains an absolute URL |
| The kernel in its own process | Commands and cursors already are its interface: everything that writes goes through a command, everything that reads names a position |
| Remote workers for extraction and small models | Jobs, `waiting` and `interrupted` already describe work that happens elsewhere and may get lost |
| A hosted deployment | Needs real identities, and rights per person. `Actor` has room for them. The token becomes a login, `x-keraia-acts-as` the list of rights to separate. The ledger stays one writer per project, so projects are the unit of distribution |
| Followers that read only | The stream is a complete, ordered log. A replica can apply it, except for the texts and blobs it would fetch separately |

What does not scale by adding machines is one project: it has one writer, on purpose. At 10^6 events the limits are the start time and the size of the file. The way out is a checkpoint that a new ledger file continues from, which the hash chain allows and this contract hides behind the cursor.

## 13. Decisions

| Decision | Reason | Rejected |
|---|---|---|
| HTTP/1.1 with server-sent events | Resuming is part of the format, any language can read it, `curl` can debug it | WebSocket: two protocols in one, own framing for errors and resuming. gRPC: a build step for a terminal client |
| One stream for everything, without filters | The gap rule stays simple: `seq` rises by one. One person's traffic is small | Filters and one stream per session: a client cannot tell a filtered event from a lost one |
| The client view of an event, not the event | Raw events hold blobs, provider traffic and long lists. 423 bytes on average instead of 727 | Raw events on the stream: every client would need the kernel's knowledge and could leak what it must not show |
| Cursor with a part of the hash | Finds a replaced ledger at once | A bare number: after a restore it silently points into another history |
| Projections computed by the server | Labels are the product. Two implementations would disagree some day | Clients that fold events |
| `affected` on frames | One retraction changes many claims; the client learns which | Reloading the document after each event |
| `Idempotency-Key` on every command, kept forever | Signing twice or paying twice is worse than a header. Restarts are common on laptops | Optional keys, or keys with a lifetime: the rare case would be the broken one |
| Approvals carry a `basis` | A version number does not change when a verdict or a premise does | `If-Match` with the ledger head: fails at every unrelated event. Version only: approves an unseen verdict |
| Decisions in one request are atomic | The person sees one outcome. Results per item leave a half-done batch to explain | Per-item results |
| `sign` and `accept_unverified` one at a time | Signing in bulk is how unread text gets signed | A batch with a confirmation dialog |
| No request that decides on "all" | Whoever decides must have had the list | Wildcards or filters in decisions |
| Jobs as resources, not in the ledger | Progress is not a fact worth keeping; results are recorded anyway | Long requests: they die with the connection. Jobs in the ledger: noise in the audit trail |
| No automatic restart of jobs and sessions | They cost money, and the human may be away | Resuming everything after a crash |
| `POST /v1/releases` returns a job | A gate asks models and registries; it takes minutes | The synchronous answer of the specification |
| A slow client reads on from the ledger | Nobody loses anything, and memory stays bounded | Closing at 4,096 frames (section 8.5) |
| `hello` as first frame | Bun sends no headers before the first byte (*measured*), so a client could not tell a slow start from a dead server | A comment line: says nothing |
| Heartbeat with the head | Detects a dead connection and a lost event with one frame | TCP keepalive: does not exist on Unix sockets |
| A client header on all requests, on both transports | One rule. It also stops pages from holding streams open | Only on commands over TCP |
| A token for TCP | A port has no owner | TCP without it: any local account could sign |
| Socket path from a file | The path has a length limit that real project folders reach | A path built by the client |
| Socket open while the ledger is checked | Progress instead of silence for a large ledger | Socket only when ready: right for small ledgers, looks dead for large ones |
| Closed requests, open responses | Typing errors in requests are found; additions do not break clients | Lenient both ways |
| 429 only for own limits | A client can act on it | Passing on the 429 of a provider: the client would slow down the wrong thing |
| Blobs served by hash, without the kinds that must not leave | One route for all bytes, cached forever | A route per kind of file |
| Chat text never answers a question | The model can write "the user confirmed" | Recognising "yes" in messages |
| Declining a plan is a message | The agent needs to know what to change | A decline button without a reason |

## 14. How this relates to the rest of the repository

### 14.1. Differences from the design specification

The specification (section 10) lists routes and leaves details open. This contract differs where the details showed a problem.

| Specification | Here | Why |
|---|---|---|
| `events?after=<seq>&follow=1` | `after` takes a cursor; the stream always follows | Section 13. Reading without following is `listLedgerEvents` |
| A client more than 4,096 frames behind is disconnected | It continues from the ledger | Section 8.5 |
| `POST /v1/releases` answers with obligations | It returns a job and the ID of a release | It takes minutes |
| `POST /v1/sources/{id}/confirm` | `recordDecisions` with `override` for the claims that cite it | The route records one decision per citing claim, so for a source nobody cites yet it would answer "done" and record nothing |
| The client header on commands in TCP mode | On every request, on both transports | Section 10.3 |
| No authentication | None on the socket, a token on TCP | Section 10.3 |
| Batch export flags in snake_case | camelCase, like every other field | One style |
| Every changing method records an event with the human as actor | `cancelJob`, `verifyBundle` and `checkBibliography` record nothing themselves; the events of jobs have the kernel or a model as actor | They change nothing in the project, or the human only started the work |
| No route | `getCapabilities`, `getProject`, `listSessions`, `listSessionItems`, `resumeSession`, `decideQuery`, `listDocuments`, `listClaims`, `listSearches`, `getSearch`, `getBlob`, `getRelease`, `verifyBundle`, `checkBibliography`, jobs, `listShellRuns`, `listLedgerEvents` | The screens of section 10.4 or a flow need them |

### 14.2. What this contract assumes about `packages/schema`

Checked against the package on 2026-12-23: the event types, all copied enumerations and patterns, and every field of every event view. Fields an event view leaves out or adds are listed with the event (`x-keraia-omits`, `x-keraia-adds`). The rest are assumptions:

1. **Keys of commands.** The event envelope is closed and has no field for a command, yet guarantee 4 must survive a restart. Needed: an optional `command {key, fingerprint, index, count}` in the envelope. It also lets the kernel recognise a command that a power cut left half written.
2. **Pause after a restart.** `session.paused.reason` has no `restart`. The API shows `pausedFor: "restart"`.
3. **Changing a decision.** `human.decided` does not say which decision it replaces. The API takes `replaces`; the ledger order decides.
4. **Several texts in a turn.** `assistant.visible` is recorded for every response with text, also when tools follow. Otherwise text between tool calls would vanish after a reload.
5. **Edited plans.** An edit by the human is a `plan.recorded` with a new ID and the human as actor, followed by `plan.confirmed`.
6. **Project ID.** The `id` of event 0.
7. **`pending`** is not in `Label`. The API adds it, and `document.built` never contains it.
8. **Premises** are recorded without versions. The API shows the versions in force, and the basis covers them.
9. **The render model** has no schema yet. It is defined here (`Render`, `RenderSegment`).
10. **Signed bytes.** `release.signed` names the document, not the build. The API takes the build of the last `release.gated` of the same release.
11. **Auditor calls** (`model.requested`, `model.responded`) are recorded without `session`, so that they are not part of the history of the generator.

### 14.3. Edge-case catalogues

`docs/server/edge-cases/` was written before this contract and calls its codes proposals. These names are final:

| Catalogue | Contract |
|---|---|
| `ahead_of_ledger`, `different_history` | `cursor_ahead`, `history_diverged` |
| `cursor_required`, `cursor_malformed` | `invalid_cursor` |
| `cursor_expired` | does not exist: no cursor and no page token expires |
| `stale_subject`, `basis_changed`, `already_decided` | `decision_conflict` with a code per item |
| `gate_stale`, `not_signed`, `already_signed` | `release_stale`, `release_not_ready`, `release_already_signed` |
| `decision_not_applicable` | `decision_not_allowed` |
| `idempotency_mismatch` | `idempotency_key_reused` |
| `precondition_required`, `unknown_field`, `duplicate_key`, `bad_json`, `bad_url` | `invalid_request` with `details.fields` |
| `ledger_unavailable`, `commit_unknown` | `outcome_unknown` |
| `ledger_incomplete` (launcher) | `ledger_truncated`, as in the kernel |
| `ledger_read_only`, `storage_full`, `resource_exhausted` | `read_only`, reason in `status.reason` |
| `shutting_down`, `writer_busy` | `stopping`, `overloaded` |
| `command_too_large` | `payload_too_large` |
| `bad_path`, `forbidden_path`, `path_not_regular` | `path_refused` |
| `launch_key_required` | `token_required` |
| `limit_reached` for streams (503) | `too_many_streams` (429) |
| `as_of` | `cursor` |

Three cases are decided differently: decisions in a batch are atomic (CC-20 has results per item; IR-25 is followed), the socket opens before the ledger check (CD-11), and HTTP errors for unknown fields are 400 (some cases say 422). Two proposals are left out until the product owner decides: refusing human acts over TCP, and asking for trust before opening a project folder from somebody else (`project_not_trusted`, `ledger_not_accepted`).

## 15. Notes for whoever builds the server

Found while measuring, on Bun 1.4.4 and macOS:

- No headers go out until the first byte of a streamed body is written. Send `hello` at once.
- A stream of `type: "bytes"` takes over the buffer it is given. A frame encoded once and sent to several clients needs a copy per connection, otherwise the second one fails with "chunk ArrayBuffer is zero-length or detached".
- The default idle timeout closed a silent stream after about 12 seconds, and `server.timeout(request, 0)` did nothing on a Unix socket. Set `idleTimeout` on the server.
- `URL` resolves `..` in paths before the router sees them, but keeps `%2F`. Decode each segment once, after routing.
- `maxRequestBodySize` answers 413 without a body.
- Binding fails with `EADDRINUSE` for a stale socket file and for a live one alike. The lock decides which it is.
- `packages/kernel/src/core/ledger.ts` keeps all events in memory. That is fine up to some 10^5 events and misses the budget of section 8.3 at 10^6.

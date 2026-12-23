# Event stream

`GET /v1/events` is the only stream. It carries every ledger event in order, and between them short-lived frames about what is going on. One connection per client is enough for all screens.

The schema is `StreamFrame` in [openapi.yaml](openapi.yaml). All frames below come from the synthetic session in [examples/](examples/README.md); long ones are shortened, which is not marked.

## 1. Opening

```http
GET /v1/events?after=2.53afc325b1144751 HTTP/1.1
Host: localhost
X-Keraia-Client: example-tui/0.1.0
Accept: text/event-stream
```

`after` is the cursor of the last position the client has applied: the `cursor` of a snapshot, or the `id` of the last `ledger` frame. `after=start` replays from event 0. `Last-Event-ID` means the same and wins if both are there. Without either the answer is `400 invalid_cursor`. There is no way to ask for "from now on", because that would hide what happened in between.

Errors before the stream have a status and the usual JSON body: `invalid_cursor`, `history_diverged`, `cursor_ahead`, `too_many_streams`, and the general ones. After a 200 there are no errors, only frames and the end of the connection.

Use an HTTP client that streams the body. The browser's `EventSource` cannot send `X-Keraia-Client`.

## 2. Frames

```text
event: hello
data: {"api":"1.0","project":"01MAH21YM3WD3601EQQMDSD2CZ","instance":"01MAH21YM0TY8420QKMC5D2YF7","from":"2.53afc325b1144751","head":"2.53afc325b1144751","heartbeatMs":15000,"frameBytes":65536}

event: ledger
id: 3.d066cf0b8ba5480c
data: {"seq":3,"id":"01MAH22491T7000C0XAPY58ZH2","ts":"2026-12-23T09:00:05.793Z","type":"session.started","session":"01MAH2248YPWPY5N7E7KBDGKA4","actor":{"kind":"human","username":"researcher"},"data":{"document":"retrieval-grounding","roles":{"generator":{"method":"llm","provider":"faux","model":"example-generator-1","family":"example/alpha","endpoint":"remote"},"extractor":{"method":"llm","provider":"faux","model":"example-generator-1","family":"example/alpha","endpoint":"remote"},"checker":{"method":"llm","provider":"faux","model":"example-generator-1","family":"example/alpha","endpoint":"remote"},"auditor":{"method":"llm","provider":"faux","model":"example-auditor-1","family":"example/beta","endpoint":"remote"}},"sandbox":{"active":true,"kind":"sandbox-exec","version":"27.0"},"tools":["propose_plan","search","read","find","write_section","revise","submit","escalate"]}}
```

- `event:` names the frame. `id:` is there for `ledger` frames only. `data:` is one line of JSON, never more. An empty line ends the frame.
- UTF-8. A character is never split between frames. At most `hello.frameBytes` bytes per frame.
- Skip frames whose `event` you do not know, and lines that begin with a colon.
- Bytes arrive in any portions. Collect until the empty line, then parse.

| Frame | `id` | What to do with it | May be missing |
|---|---|---|---|
| `hello` | no | First frame of every connection. Compare `instance` and `project` | never |
| `ledger` | cursor | Apply once, in order. Section 8 | never |
| `caught_up` | no | Everything up to `head` has been delivered; live from here | never |
| `session` | no | Replaces what you know about the state of that session | yes |
| `job` | no | Replaces the job with that ID | yes |
| `status` | no | Replaces the state of the server | yes |
| `delta` | no | Live text of the agent. Section 6 | yes |
| `progress` | no | What a call is doing right now. For a spinner | yes |
| `heartbeat` | no | The connection lives; `head` is the last event | no, every 15 s |
| `bye` | no | The server stops. Reconnect with a random wait | yes |

Only `ledger` frames are facts. Everything else is lost on a disconnect and never repeated. After `caught_up` the server sends the present `status`, a `session` frame for each live session and a `job` frame for each active job, so that nothing has to be remembered.

## 3. Order

1. `seq` of `ledger` frames rises by exactly 1 within a connection. The first one is `after` + 1.
2. An event is sent after its write was synced, never before.
3. Several events of one command are separate frames. Between them the state is unfinished: a claim without its checks is `pending`. Do not draw conclusions from a missing follow-up.
4. A frame that is not `ledger` keeps its place: a `delta` of a call comes before the `model.responded` that ends it.
5. A `job` frame with a final state comes after the ledger events of that job.
6. There is no order between the stream and the response to a command.

## 4. Gaps

The client keeps one variable, the cursor of the last applied event.

```text
on ledger frame f:
  if f.data.seq == last.seq + 1:  apply f; last = f.id
  else if f.data.seq <= last.seq: ignore f            # already applied
  else:                           close; reconnect with after = last
on heartbeat h:
  if seq(h.head) > last.seq:      close; reconnect with after = last
on caught_up c:
  the same test with c.head
```

`seq` is the number before the dot of a cursor. Any gap is a fault: the stream has no filter that could explain it. Reconnecting repairs it. If the same gap appears three times, stop, say so, and suggest `keraia-kernel verify`.

An event type the client does not know, or one with `withheld: true`, still advances the cursor.

## 5. Resuming

### 5.1. After a lost connection

In the recorded session the connection breaks while the agent reads its second source. The client has applied event 41 and asks for the rest:

```http
GET /v1/events?after=41.2d1a19c5c3dc9671
```

```text
event: hello
data: {"api":"1.0","project":"01MAH21YM3WD3601EQQMDSD2CZ","instance":"01MAH21YM0TY8420QKMC5D2YF7","from":"41.2d1a19c5c3dc9671","head":"56.89b25449944d53e5","heartbeatMs":15000,"frameBytes":65536}

event: ledger
id: 42.28c77a5eb599e95e
data: {"seq":42,"id":"01MAH22J1SD1K91Y8FZH6SKWKB","ts":"2026-12-23T09:00:19.897Z","type":"model.requested","session":"01MAH2248YPWPY5N7E7KBDGKA4","actor":{"kind":"kernel","version":"0.1.0"},"data":{"call":"01MAH22J1PVC0V59QZ8VYQYP00","attempt":1,"role":"generator","model":"example-generator-1","family":"example/alpha"}}

event: ledger
id: 43.70cb2f23c977ff26
data: {"seq":43,"id":"01MAH22JGAZ2C4APX3XNQBDRHQ","ts":"2026-12-23T09:00:20.362Z","type":"model.responded","session":"01MAH2248YPWPY5N7E7KBDGKA4","actor":{"kind":"kernel","version":"0.1.0"},"data":{"call":"01MAH22J1PVC0V59QZ8VYQYP00","attempt":1,"outcome":"ok","stop":"tool_use","model":"example-generator-1","family":"example/alpha","usage":{"input":1200,"output":140,"cacheRead":0,"cacheWrite":0}}}

: … 12 more ledger frames …

event: ledger
id: 56.89b25449944d53e5
data: {"seq":56,"id":"01MAH22N2GND7KYM7MFS51CY4D","ts":"2026-12-23T09:00:22.992Z","type":"tool.completed","session":"01MAH2248YPWPY5N7E7KBDGKA4","actor":{"kind":"kernel","version":"0.1.0"},"data":{"invocation":"01MAH22JGA4QSYNMHH7VYVJFBG","durationMs":2624,"refs":{"source":"doi:10.5555/keraia-fixture.b"}}}

event: caught_up
data: {"head":"56.89b25449944d53e5"}

event: status
data: {"state":"ready","warnings":[{"code":"durability_os","message":"Commits reach the operating system, not the storage device. A power cut can lose the last events."}],"upstreams":[]}

event: session
data: {"session":"01MAH2248YPWPY5N7E7KBDGKA4","state":"running","turn":"01MAH22DSYEBK4182SWXPC4P0Y","steps":{"used":4,"limit":200},"pendingInputs":0,"pendingChecks":0}
```

`hello.head` shows how much is coming. Frames before `caught_up` are history: they have no `affected`, and the client must not raise prompts, sounds or notifications for them.

### 5.2. Snapshot, then tail

A client that starts does not replay. It reads `getProject` and whatever its screen shows, and opens the stream with the **smallest** `cursor` among those answers. Events that are already contained in a snapshot arrive again; applying them does no harm, because the client reacts to an event by reading (section 9), not by calculating.

After `caught_up`, if any `ledger` frame came before it, the client reads its visible projections once more. During a long replay it does not read after each event.

A client that has fallen behind by more than some 10,000 events can throw away its cursor and start from a snapshot.

### 5.3. `caught_up` more than once

When a connection cannot keep up, the server continues it from the ledger file. It leaves out frames that are not `ledger`, and sends `caught_up` again when it is back at the end. The client treats that like the first one. No event is lost.

### 5.4. Another history

```http
GET /v1/events?after=12.0000000000000000

HTTP/1.1 409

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

`409 cursor_ahead` has the same meaning and the same body. The ledger was restored or replaced, or it lost its end in a power cut and a person accepted that. Drop the cursor and every projection, start from `getProject`, tell the human. Do not retry with the same cursor.

### 5.5. Another process

`hello.instance` differs from the last one: the server was restarted. The cursor is still good. Live text, job progress and `status` are void.

## 6. Live text

```text
event: delta
data: {"session":"01MAH2248YPWPY5N7E7KBDGKA4","call":"01MAH224AT8MYD8PBJ3KECCWA5","attempt":1,"offset":0,"text":"I will propose a plan first: one section, source","channel":"work","verified":false}

event: ledger
id: 7.d440421ed1332096
data: {"seq":7,"id":"01MAH224WMZW34Q3RJF501M1HR","ts":"2026-12-23T09:00:06.420Z","type":"model.responded","session":"01MAH2248YPWPY5N7E7KBDGKA4","actor":{"kind":"kernel","version":"0.1.0"},"data":{"call":"01MAH224AT8MYD8PBJ3KECCWA5","attempt":1,"outcome":"ok","stop":"tool_use","model":"example-generator-1","family":"example/alpha","usage":{"input":1200,"output":60,"cacheRead":0,"cacheWrite":0}}}

event: ledger
id: 8.88b9e19df74afa15
data: {"seq":8,"id":"01MAH224WSJ9DEN43Q6EDBCYYN","ts":"2026-12-23T09:00:06.425Z","type":"assistant.visible","session":"01MAH2248YPWPY5N7E7KBDGKA4","actor":{"kind":"kernel","version":"0.1.0"},"data":{"call":"01MAH224AT8MYD8PBJ3KECCWA5","content":{"channel":"work","verified":false,"text":"I will propose a plan first: one section, sources from 2020 on.","marks":[{"start":55,"end":59,"kind":"number"}],"truncated":false}}}
```

- `offset` counts code points from the start of the text of this `call` and `attempt`. If it is not the length of what the client holds, some deltas were dropped: read `getSession` and take `live`, or wait for `assistant.visible`.
- Each delta is clean by itself. Joining two never creates an escape sequence.
- After `model.responded` for a `call` and `attempt` there are no more deltas for it. If its `outcome` is `error`, discard the text. A new attempt starts at offset 0.
- `assistant.visible` has the whole text with the marks of the linter and replaces the deltas. A response without text has none.
- Deltas come from the generator only. The other roles and the reasoning of models are not streamed.
- The text is unverified, always. `channel` and `verified` say so in every frame.

## 7. State frames

```text
event: session
data: {"session":"01MAH2248YPWPY5N7E7KBDGKA4","state":"idle","steps":{"used":0,"limit":200},"pendingInputs":0,"pendingChecks":0}

event: progress
data: {"session":"01MAH2248YPWPY5N7E7KBDGKA4","call":"01MAH224AT8MYD8PBJ3KECCWA5","phase":"thinking"}

event: job
data: {"job":"01MAH22QBNPJ46ZB6E2CJWQJ92","kind":"audit","state":"running","document":"retrieval-grounding","createdAt":"2026-12-23T09:00:25.333Z","startedAt":"2026-12-23T09:00:25.333Z","cancelRequested":false,"progress":{"phase":"checking claims","done":0,"total":5}}

event: status
data: {"state":"ready","warnings":[{"code":"durability_os","message":"Commits reach the operating system, not the storage device. A power cut can lose the last events."}],"upstreams":[]}

event: heartbeat
data: {"head":"170.dbe777b27a077d83","at":"2026-12-23T09:02:02.164Z"}

event: bye
data: {"reason":"stopping"}
```

- `session` has the whole short state. `waiting` appears when the work stands still for a provider, a registry or a free slot. For the question itself read `getSession`.
- `job` is a `Job` without `result`. Read that with `getJob` once the state is final.
- `status` is a `ServerStatus`. With `state: "read_only"` the client blocks commands.
- `heartbeat` is queued behind the events up to its `head`. If nothing at all arrives for 45 seconds, close and reconnect.
- `bye` announces an orderly stop. Without it the connection just ends, which means the same.

## 8. Ledger events

`data` is a `LedgerEvent`: `seq`, `id`, `ts`, `type`, `session` for events of a session, `actor`, and `data` with the fields below.

```text
event: ledger
id: 107.0cf60074057bc89c
data: {"seq":107,"id":"01MAH22RE0PH3V5NYD8T83BZ5D","ts":"2026-12-23T09:00:26.432Z","type":"check.recorded","actor":{"kind":"model","role":"auditor","provider":"faux","model":"example-auditor-1","family":"example/beta"},"data":{"check":"01MAH22RDXPMB8T9V4K29R1ZFK","target":{"claim":"01MAH22NJVSA07WBBVSF9F7D56","version":1},"code":"M-SUPPORT-AUDIT","verdict":"fail","flags":[],"reason":"partially_supported","issue":"scope"},"affected":{"claims":[{"claim":"01MAH22NJVSA07WBBVSF9F7D56","version":1,"document":"retrieval-grounding","label":"rejected","by":"M"},{"claim":"01MAH22NJVWB3Z1A0FVAQ249FD","version":1,"document":"retrieval-grounding","label":"rejected","by":"D"}],"more":false}}
```

- **`data.data`** is the view of the event for clients. Its fields have the names and types of the payload in `packages/schema`. The last column of the table lists what is left out, and which fields are added or replaced by something readable. The complete event is in `listLedgerEvents`.
- **`affected`** lists claims whose label or basis this event changed, at most 200, with `more: true` when there are others. In the example an audit rejects a paraphrase, and the inference built on it falls with it. Only on frames after `caught_up`.
- **`actor`** says who acted: the kernel, a model in a role, the human, a tool.
- `ts` is for display. Clocks jump; `seq` does not.
- Views of `check.recorded`, `audit.*`, `probe.recorded` and `queue.item_created`, and `affected`, contain what the auditor said. They are for the person and must never be put into a message to the agent.
- A probe is a trap for the auditor, not a claim. `verdict: "fail"` is the right answer.

One example of every type is in [examples/events.sse.jsonl](examples/events.sse.jsonl).

### Project and document

| Type | Meaning | Fields (`?` optional) | Left out; *added or replaced* |
|---|---|---|---|
| `project.initialized` | A project was created. Always event 0. | `kind` (project, check-bib), `name`, `format` (keraia/ledger@1) |  |
| `config.recorded` | The configuration was read. Read `getProject` for the public part. | `hash` | config |
| `policy.recorded` | The policy was read. | `hash` | policy |
| `glossary.updated` | Terms allowed to contain digits changed. | `added`, `removed` |  |
| `document.created` | First confirmed plan of a document. | `document`, `title`, `language`, `plan` |  |
| `document.branch_selected` | Another branch is active. | `document`, `branch` |  |
| `plan.recorded` | A plan was proposed, or edited by a person. | `plan`, `document`, `version`, `question` | scope, outline |
| `plan.confirmed` | A plan is in force. | `plan`, `auto` |  |
| `document.submitted` | The agent handed the document in. | `document`, `branch`, `documentHash` | ir, note; *documentHash* |
| `document.built` | Files under `out/` were written. | `build`, `document`, `branch`, `profile`, `targets`, `documentHash` | ir, report, files, labels, policy, algorithms; *documentHash* |

### Session and conversation

| Type | Meaning | Fields (`?` optional) | Left out; *added or replaced* |
|---|---|---|---|
| `session.started` | A session began. | `document`, `roles`, `sandbox`, `tools`, `continues?` | config, policy, instructions, prompts, plugins, algorithms; *tools* |
| `session.branched` | A session split off at an earlier event. | `document`, `parent`, `from` |  |
| `session.paused` | Work stopped. Read `getSession` for what is needed. | `reason`, `escalation?` |  |
| `session.resumed` | Work goes on. | `cause` (input, escalation_answered, plan_confirmed, query_confirmed, restart, user) |  |
| `session.ended` | The session accepts no more input. | `reason` (completed, step_limit, awaiting_human, error, user, superseded) |  |
| `context.epoch_started` | The agent starts again from a digest. | `epoch`, `reason` (session_started, size, plan_changed, session_continued) | digest |
| `input.received` | A message for the agent. `input` is the event ID. Only `origin: user` is the human. | `input`, `mode` (queue, steer), `origin` (user, gate, checker_result, plan_confirmed, escalation_answer, revision_request, web_candidates, workspace_changed), `text`, `truncated` | *input, text, truncated* |
| `model.requested` | A model call began. Checker, extractor and auditor calls appear too. | `call`, `attempt`, `role`, `model`, `family` | provider, params, epoch |
| `model.responded` | A model call ended. No more deltas for this call and attempt. | `call`, `attempt`, `outcome` (ok, error), `stop?` (end, tool_use, length, refusal), `model?`, `family?`, `usage?`, `error?` | raw, responseId, status |
| `assistant.visible` | Text of the agent, linted. Replaces the deltas of the call. | `call`, `content` (WorkText) | text, markup, unbound; *content* |
| `escalation.raised` | The agent asks and waits. | `escalation`, `kind` (infeasible, no_access, decision, question), `message` (WorkText), `claim?` | options; *message* |
| `escalation.answered` | The human answered. | `escalation`, `option?` | answer |

### Tools and workspace

| Type | Meaning | Fields (`?` optional) | Left out; *added or replaced* |
|---|---|---|---|
| `tool.called` | A tool call began. | `invocation`, `call`, `tool`, `summary` (WorkText) | toolCallId, arguments; *summary* |
| `tool.completed` | A tool call succeeded. | `invocation`, `durationMs`, `refs` | output, content; *refs* |
| `tool.failed` | A tool call failed. | `invocation`, `reason` (exception, timeout, aborted, interrupted, result_not_stored, sandbox_failed, network_refused, manifest_failed), `durationMs?` | content |
| `tool.denied` | The kernel refused a tool call. | `invocation`, `reason`, `durationMs?` | content |
| `exec.started` | A shell command began in the sandbox. | `run`, `command`, `dir`, `invocation?` | sandbox, env, before, timeoutMs, memoryLimited; *command* |
| `exec.completed` | A shell command ended. | `run`, `timedOut`, `durationMs`, `changed`, `truncated`, `exit?`, `signal?` | after, stdout, stderr; *changed* |
| `workspace.written` | A file in `work/` was written by a tool or restored. | `path`, `by` (ws_write, ws_edit, restore), `sha256` | before, blob; *sha256* |
| `workspace.observed` | Files in `work/` changed outside the tools. | `changed`, `at` (session_start, before_exec) | manifest, changes; *changed* |

### Sources

| Type | Meaning | Fields (`?` optional) | Left out; *added or replaced* |
|---|---|---|---|
| `search.performed` | A search ran. A registry in `undetermined` did not answer. | `trace`, `query`, `registries`, `found`, `undetermined` | filters, results, responses; *found, undetermined* |
| `source.registered` | A work entered the project. | `source`, `title`, `via` (registry, library, web) | aliases, csl, cslOrigin, versions, responses; *title* |
| `source.merged` | Two IDs turned out to be one work. | `from`, `into`, `reason` (published_version, duplicate, human) | responses |
| `snapshot.stored` | Bytes of a source were stored. | `snapshot`, `source`, `readAs`, `origin`, `access`, `bytes`, `degraded?` (no_open_access, extraction_failed, js_required) | content, readVersion, url, finalUrl, fetchedAt, contentType, license, redistributable, attempts; *snapshot* |
| `snapshot.extracted` | Text was extracted, or not. | `snapshot`, `outcome` (ok, failed), `reason?` (timeout, crashed, invalid_output, worker_unavailable, unsupported) | text, structure, extractor, hidden |
| `fragments.segmented` | The text was cut into fragments. | `snapshot`, `count` | text, segmenter, selectors, fragments; *count* |
| `handle.issued` | The kernel gave the agent a handle. | `handle`, `kind` | document, target; *kind* |
| `bibkey.assigned` | A BibTeX key was fixed. | `source`, `key` |  |

### Claims and checks

| Type | Meaning | Fields (`?` optional) | Left out; *added or replaced* |
|---|---|---|---|
| `claim.asserted` | A claim entered the document. Its checks follow. | `claim`, `version`, `document`, `section`, `slot` (heading, body), `paragraph`, `ord`, `kind`, `supersedes?` | cm, ir, evidence, premises, traces, line |
| `claim.revised` | A claim has a new version. Decisions on the old one do not carry over. | `claim`, `version`, `document`, `section`, `kind`, `postAudit` | cm, ir, evidence, premises, traces, line; *document, section* |
| `claim.retracted` | A claim left the document. | `claim`, `version`, `document`, `section`, `reason` (revised_away, section_replaced, human) | *document, section* |
| `claim.parked` | Attempts are used up; the human decides. | `claim`, `version`, `document`, `section`, `attempts` | *document, section* |
| `claim.escalated` | The agent asked the human about a claim. | `claim`, `version`, `document`, `section`, `escalation` | *document, section* |
| `check.recorded` | A check ended. For the human only when `code` is `M-SUPPORT-AUDIT`. | `check`, `target`, `code`, `verdict`, `flags`, `reason?`, `issue?`, `score?` | algorithm, inputs, responses, method, resolved, runs |
| `probe.recorded` | One control probe was answered. `fail` is the right answer. Not a claim; never list it among claims. | `probe`, `audit`, `kind` (fragment_swap, number_swap, antonym), `verdict` | of, statement, fragments, issue, call |
| `audit.started` | An audit began. `total` counts claims and probes together. | `audit`, `document`, `trigger` (submit, release_gate, manual), `total` | seed, auditor, prompt, claims, probes; *total* |
| `audit.completed` | An audit ended. | `audit`, `outcome` (completed, aborted), `verdicts`, `probes`, `gap` |  |

### Review and release

| Type | Meaning | Fields (`?` optional) | Left out; *added or replaced* |
|---|---|---|---|
| `release.gated` | A release gate ended. `obligations` is their number. | `release`, `document`, `build`, `outcome` (ready, blocked), `obligations` | ir; *obligations* |
| `release.sampled` | A random sample was drawn. | `release`, `population`, `size` | seed, claims; *size* |
| `release.signed` | The human signed. | `release`, `document`, `documentHash` | ir, statement; *documentHash* |
| `bundle.exported` | A bundle was written to `bundles/`. | `file`, `sha256`, `bytes`, `format`, `profile` (draft, release, check-bib), `document?`, `release?` | head, included |
| `queue.item_created` | Something needs the human. | `item`, `document`, `priority`, `kind`, `claim?`, `source?`, `check?` |  |
| `human.decided` | The human decided. Fields depend on `decision`. | `decision`, `claim?`, `version?`, `item?`, `check?`, `source?`, `release?`, `obligation?`, `plan?`, `files?`, `services?` | on, comment, observed, reason |

### Service

| Type | Meaning | Fields (`?` optional) | Left out; *added or replaced* |
|---|---|---|---|
| `ledger.lock_recovered` | The previous server did not stop cleanly. | `pid`, `startedAt?` |  |
| `ledger.recovered` | The end of the ledger was repaired. With `lost`, a person accepted that confirmed events are gone: the ledger once ended at `lost.head`, and numbers from `lost.from` on are used again. | `removedBytes`, `lost?` | removedSha256; *lost* |

`bibliography.recorded` exists in `packages/schema` as well, but only in the separate ledger of a bibliography check. It never appears on this stream.

## 9. What to read after an event

React by reading a projection again, not by computing it. Wait 100 ms after the first event to collect the ones that follow, send at most one request per projection at a time, and send `If-None-Match`. Read only what is on the screen.

| After | Read or do |
|---|---|
| `project.initialized`, `model.requested`, `handle.issued`, `bibkey.assigned` | nothing |
| `config.recorded`, `policy.recorded`, `glossary.updated` | `getProject` |
| `document.created` | `listDocuments` |
| `document.branch_selected` | `getDocument`, `renderDocument` |
| `plan.recorded` | `getPlan` when it is on the screen |
| `plan.confirmed` | `getPlan`, `getSession` |
| `session.started`, `session.branched` | `listSessions` |
| `session.paused`, `session.resumed`, `session.ended`, `escalation.raised`, `escalation.answered` | `getSession` |
| `context.epoch_started` | add a line to the conversation |
| `input.received` | add it to the conversation |
| `model.responded` | end of live text; on `outcome: error` discard it |
| `assistant.visible` | replace the live text of `call` |
| `tool.called` | add an activity line |
| `tool.completed`, `tool.failed`, `tool.denied` | complete the line |
| `exec.started` | `listShellRuns` |
| `exec.completed` | `listShellRuns`, `getWorkspace` |
| `workspace.written`, `workspace.observed` | `getWorkspace` |
| `search.performed` | `getSearch` when opened |
| `source.registered` | `listSources` |
| `source.merged` | `listSources`; follow `into` |
| `snapshot.stored`, `snapshot.extracted`, `fragments.segmented` | `getSource` when open |
| `claim.asserted` | `renderDocument` |
| `claim.revised`, `claim.retracted` | `renderDocument`, `getClaim` when open |
| `claim.parked`, `claim.escalated` | `getClaim` when open |
| `check.recorded` | what `affected` names; `getSource` for a source |
| `probe.recorded` | nothing; never show it as a claim |
| `audit.started`, `audit.completed`, `document.submitted`, `document.built` | `getDocument` |
| `release.gated`, `release.sampled` | `getRelease` |
| `release.signed` | `getRelease`, `getDocument` |
| `bundle.exported` | `getDocument`, `getRelease` when open |
| `queue.item_created` | `listQueue` |
| `human.decided` | `listQueue`, `getClaim` when open |
| `ledger.lock_recovered` | tell the human once |
| `ledger.recovered` | tell the human once; with `lost`, say which events are gone |

## 10. Rules for the server

1. Publish after the sync, in the order of the ledger. One event that cannot be converted to its view is sent with `withheld: true` and empty `data`, and logged. It must not stop the stream.
2. Encode a frame once and share it. A connection keeps a position in the shared buffer of 4,096 frames.
3. Switching from replay to live has no gap and no repetition: read the ledger up to the end, then check under the same lock that nothing was added before joining the buffer.
4. A connection outside the buffer goes back to the file. At most 4 connections read history at the same time; the others have had their `hello` and wait.
5. Join deltas of one call for up to 50 ms or 4 KiB. Drop `delta` and `progress` first when a connection is slow. Keep only the latest `session`, `job` and `status` frame per subject.
6. Never drop a `ledger` frame, and never close a connection because it is behind. Close it when it has taken no bytes for 60 seconds.
7. Cut long texts so that a frame stays within 65,536 bytes, at a code point boundary, with `truncated: true`.
8. A new event type without a view reaches clients as `withheld`. Tests must fail when a type of `packages/schema` has neither a view nor a decision to withhold it.

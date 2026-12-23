# Event stream

`GET /v1/events` is the only stream. It carries every ledger event in order, and between them short-lived frames about what is going on. One connection per client is enough for all screens.

The schema is `StreamFrame` in [openapi.yaml](openapi.yaml). All frames below come from the synthetic session in [examples/](examples/README.md); nothing in them is shortened.

## 1. Opening

<!-- generated: stream request stream -->
```http
GET /v1/events?after=2.3bdfd07989a9299e HTTP/1.1
Host: localhost
X-Keraia-Client: example-tui/0.1.0
Accept: text/event-stream
```
<!-- end of generated -->

`after` is the cursor of the last position the client has applied: the `cursor` of a snapshot, or the `id` of the last `ledger` frame. `after=start` replays from event 0. `Last-Event-ID` means the same and wins if both are there. Without either the answer is `400 invalid_cursor`. There is no way to ask for "from now on", because that would hide what happened in between.

Errors before the stream have a status and the usual JSON body: `invalid_cursor`, `history_diverged`, `too_many_streams`, and the general ones. After a 200 there are no errors, only frames and the end of the connection.

Use an HTTP client that streams the body. The browser's `EventSource` cannot send `X-Keraia-Client`.

## 2. Frames

<!-- generated: frames 1:hello, 1:session.started -->
```text
event: hello
data: {"api":"1.0","projection":"label@1+render@1","project":"01MAH21YM0CXA6HMNSRCPSAD66","instance":"01MAH21YM053H7K33Q3SN5G9PS","head":"2.3bdfd07989a9299e","heartbeatMs":15000}

event: ledger
id: 3.e1b5368d7df82526
data: {"seq":3,"id":"01MAH2248YK8VP33C0EDP5VFVC","ts":"2026-12-23T09:00:05.790Z","type":"session.started","session":"01MAH2248V0RDRM8501A2Y1VYR","actor":{"kind":"human","username":"researcher"},"data":{"document":"retrieval-grounding","roles":{"auditor":{"endpoint":"remote","family":"google/gemini","method":"llm","model":"gemini-helium","provider":"openai-chat"},"checker":{"endpoint":"remote","family":"example/alpha","method":"llm","model":"example-generator-1","provider":"faux"},"extractor":{"endpoint":"remote","family":"example/alpha","method":"llm","model":"example-generator-1","provider":"faux"},"generator":{"endpoint":"remote","family":"example/alpha","method":"llm","model":"example-generator-1","provider":"faux"}},"sandbox":{"active":true,"kind":"sandbox-exec","version":"27.0"},"tools":["propose_plan","search","read","find","write_section","revise","submit","escalate"]}}
```
<!-- end of generated -->

- `event:` names the frame. `id:` is there for `ledger` frames only. `data:` is one line of JSON, never more. An empty line ends the frame.
- UTF-8. A character is never split between frames. A frame has at most 64 KiB.
- Skip frames whose `event` you do not know, and lines that begin with a colon.
- Bytes arrive in any portions. Collect until the empty line, then parse.

| Frame | `id` | What to do with it | May be missing |
|---|---|---|---|
| `hello` | no | First frame of every connection. Compare `project`, `instance` and `projection`. Another `project` means another ledger: section 5.4. The other two: section 5.5 | never |
| `ledger` | cursor | Apply once, in order. Section 8 | never |
| `caught_up` | no | Everything up to `head` has been delivered; live from here | never |
| `behind` | no | This connection could not keep up. Section 5.3 | never |
| `session` | no | Replaces what you know about the state of that session | yes |
| `job` | no | Replaces the job with that ID | yes |
| `status` | no | Replaces the state of the server | yes |
| `delta` | no | Live text of the agent. Section 6 | yes |
| `progress` | no | What a call is doing right now. For a spinner | yes |
| `heartbeat` | no | The connection lives. Test `head` for a gap, section 4 | no, every `hello.heartbeatMs` |
| `bye` | no | The server ends in good order. Section 7 | yes |

Only `ledger` frames are facts. Everything else is lost on a disconnect and never repeated. A connection is **live** from `caught_up` until `behind` or its end. `session`, `job`, `status`, `delta` and `progress` come only while it is live. After every `caught_up` the server sends the present `status`, a `session` frame for each live session and a `job` frame for each active job, so that nothing has to be remembered.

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

`seq` is the number before the dot of a cursor. `heartbeat.head` never runs ahead of what this connection was sent: while live it is the last event of the ledger, during a replay the last event delivered here. So the test holds at all times. `hello.head` and `behind.head` name the end of the ledger instead, and are not for this test. Any gap is a fault: the stream has no filter that could explain it. Reconnecting repairs it. If the same gap appears three times, stop, say so, and suggest `keraia-kernel verify`.

An event type the client does not know, or one with `withheld: true`, still advances the cursor.

## 5. Resuming

### 5.1. After a lost connection

In the recorded session the connection breaks while the agent reads its second source. The client asks for everything after the last event it has applied:

<!-- generated: resumed connection -->
```http
GET /v1/events?after=41.01658b64799feefc
```

```text
event: hello
data: {"api":"1.0","projection":"label@1+render@1","project":"01MAH21YM0CXA6HMNSRCPSAD66","instance":"01MAH21YM053H7K33Q3SN5G9PS","head":"56.2f4e4c4e918a36b7","heartbeatMs":15000}

event: ledger
id: 42.3b870700596cb569
data: {"seq":42,"id":"01MAH22J1PNZG74KNEYBQXG818","ts":"2026-12-23T09:00:19.894Z","type":"model.requested","session":"01MAH2248V0RDRM8501A2Y1VYR","actor":{"kind":"kernel","version":"0.1.0"},"data":{"call":"01MAH22J1KBJKG71PVME74T9T7","attempt":1,"role":"generator","model":"example-generator-1","family":"example/alpha"}}

event: ledger
id: 43.252f06f7af02c5f3
data: {"seq":43,"id":"01MAH22JG7WPJ80DP17RKD6390","ts":"2026-12-23T09:00:20.359Z","type":"model.responded","session":"01MAH2248V0RDRM8501A2Y1VYR","actor":{"kind":"kernel","version":"0.1.0"},"data":{"call":"01MAH22J1KBJKG71PVME74T9T7","attempt":1,"outcome":"ok","stop":"tool_use","model":"example-generator-1","family":"example/alpha","usage":{"cacheRead":0,"cacheWrite":0,"input":1200,"output":140}}}

: … 12 more ledger frames …

event: ledger
id: 56.2f4e4c4e918a36b7
data: {"seq":56,"id":"01MAH22N2D7QCSWV3CQEDAY4X6","ts":"2026-12-23T09:00:22.989Z","type":"tool.completed","session":"01MAH2248V0RDRM8501A2Y1VYR","actor":{"kind":"kernel","version":"0.1.0"},"data":{"invocation":"01MAH22JG7J255YYJ3N6M0WA81","durationMs":2624,"refs":{"source":"doi:10.5555/keraia-fixture.b"}}}

event: caught_up
data: {"head":"56.2f4e4c4e918a36b7"}

event: status
data: {"state":"ready","warnings":[{"code":"durability_os","message":"Commits reach the operating system, not the storage device. A power cut can lose the last events."}],"upstreams":[]}

event: session
data: {"session":"01MAH2248V0RDRM8501A2Y1VYR","state":"running","turn":"01MAH22DSVD92DZE028Z62TCNX","steps":{"used":4,"limit":200},"unreadInputs":0,"pendingChecks":0}
```
<!-- end of generated -->

`hello.head` shows how much is coming. Frames before `caught_up` are history: they have no `affected`, and the client must not raise prompts, sounds or notifications for them.

### 5.2. Snapshot, then tail

A client that starts does not replay. It reads `getProject` and whatever its screen shows, and opens the stream with the **smallest** `cursor` among those answers. Events that are already contained in a snapshot arrive again. For everything the client *reads* after an event (section 9) this does no harm. What it *adds* itself would double, and that is only the conversation: skip an event for the conversation if its `seq` is not greater than the `cursor` of the page of `listSessionItems` that is on the screen. The `seq` of an entry is that of the event that began it, so a later event of the same entry, such as `tool.completed`, changes the entry instead of adding one.

After `caught_up`, if any `ledger` frame came before it, the client reads its visible projections once more. During a long replay it does not read after each event.

A client that has missed more than some 10,000 events can throw away its cursor and start from a snapshot.

### 5.3. `behind`, and `caught_up` more than once

When a connection cannot keep up, the server sends `behind` and continues it from the ledger file. No event is lost, but the frames are history again, without `affected`. So nothing tells the client that a label on its screen has changed. Until the next `caught_up` it

- marks its projections as possibly out of date,
- offers no approvals and sends none,
- offers only the commands that `tui-guide.md`, section 3.1, lists for this state.

The second `caught_up` is treated like the first: read the visible projections again, then go on as usual. In the recorded session this happens once, during the audit.

### 5.4. Another history

<!-- generated: exchange diverged -->
```http
GET /v1/events?after=12.0000000000000000

HTTP/1.1 409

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

The ledger was restored or replaced, or it lost its end in a power cut and a person accepted that. Drop the cursor and every projection, start from `getProject`, tell the human. Do not retry with the same cursor.

### 5.5. Another process

`hello.instance` differs from the last one: the server was restarted. The cursor is still good. Live text, job progress and `status` are void.

If `hello.projection` differs as well, the new server computes labels or the render model by other rules. Then all projections the client holds are void, although no event says so. Read them again.

## 6. Live text

<!-- generated: frames 1:delta, 1:model.responded, 1:assistant.visible -->
```text
event: delta
data: {"session":"01MAH2248V0RDRM8501A2Y1VYR","call":"01MAH224AQ4E6P92K7BWQ6XY4V","attempt":1,"offset":0,"text":"I will propose a plan first: one section, source","channel":"work","verified":false}

event: ledger
id: 7.ae4628d8de9ff9e8
data: {"seq":7,"id":"01MAH224WHP84MF803WN711E2P","ts":"2026-12-23T09:00:06.417Z","type":"model.responded","session":"01MAH2248V0RDRM8501A2Y1VYR","actor":{"kind":"kernel","version":"0.1.0"},"data":{"call":"01MAH224AQ4E6P92K7BWQ6XY4V","attempt":1,"outcome":"ok","stop":"tool_use","model":"example-generator-1","family":"example/alpha","usage":{"cacheRead":0,"cacheWrite":0,"input":1200,"output":60}}}

event: ledger
id: 8.73b16cb3e56dbbfd
data: {"seq":8,"id":"01MAH224WP6QBVPVBS4Q38JM3F","ts":"2026-12-23T09:00:06.422Z","type":"assistant.visible","session":"01MAH2248V0RDRM8501A2Y1VYR","actor":{"kind":"kernel","version":"0.1.0"},"data":{"call":"01MAH224AQ4E6P92K7BWQ6XY4V","content":{"channel":"work","verified":false,"text":"I will propose a plan first: one section, sources from 2020 on.","marks":[{"start":55,"end":59,"kind":"number"}],"truncated":false}}}
```
<!-- end of generated -->

- `offset` counts code points from the start of the text of this `call` and `attempt`. If it is not the length of what the client holds, some deltas were dropped: read `getSession` and take `live`, or wait for `assistant.visible`.
- Each delta is clean by itself. Joining two never creates an escape sequence.
- After `model.responded` for a `call` and `attempt` there are no more deltas for it. If its `outcome` is `error`, discard the text. A new attempt starts at offset 0.
- `assistant.visible` has the whole text with the marks of the linter and replaces the deltas. A response without text has none.
- Deltas come from the generator only. The other roles and the reasoning of models are not streamed.
- The text is unverified, always. `channel` and `verified` say so in every frame.

## 7. State frames

<!-- generated: frames 1:session, 1:progress, 2:job, 1:status, 2:heartbeat, 2:bye -->
```text
event: session
data: {"session":"01MAH2248V0RDRM8501A2Y1VYR","state":"idle","steps":{"used":0,"limit":200},"unreadInputs":0,"pendingChecks":0}

event: progress
data: {"session":"01MAH2248V0RDRM8501A2Y1VYR","call":"01MAH224AQ4E6P92K7BWQ6XY4V","phase":"thinking"}

event: job
data: {"job":"01MAH22QD2267SWRNMK5380WA3","kind":"audit","state":"running","revision":1,"document":"retrieval-grounding","createdAt":"2026-12-23T09:00:25.375Z","startedAt":"2026-12-23T09:00:25.375Z","cancelRequested":false,"progress":{"phase":"checking claims","done":0,"total":5}}

event: status
data: {"state":"ready","warnings":[{"code":"durability_os","message":"Commits reach the operating system, not the storage device. A power cut can lose the last events."}],"upstreams":[]}

event: heartbeat
data: {"head":"182.5e7346805bc3e3f7","at":"2026-12-23T09:02:13.259Z"}

event: bye
data: {"reason":"stopping"}
```
<!-- end of generated -->

- `session` has the whole short state. `waiting` appears when the work stands still for a provider, a registry, a free slot or the answer of a colleague. A conversation with a colleague has frames of its own, under the ID that `refs.session` of the call names. For the question itself read `getSession`.
- `job` is a `Job` without `result`. Read that with `getJob` once the state is final. Between a frame and an answer about the same job the higher `revision` is newer.
- `status` is a `ServerStatus`. With `state: "read_only"` the client blocks commands.
- `heartbeat` is queued behind the events up to its `head`. If nothing at all arrives during three times `hello.heartbeatMs`, close and reconnect. A disk that hangs stops heartbeats as well.
- `bye` ends the connection in good order. `restarting`: a new server follows, reconnect with a random wait; if none answers within 30 s, offer to run the launcher. `stopping`: a person stopped the server; start it again only after a key press. A connection that ends **without** `bye` means a crash or a lost connection. Only then may a client run the launcher by itself.

## 8. Ledger events

`data` is a `LedgerEvent`: `seq`, `id`, `ts`, `type`, `session` for events of a session, `actor`, and `data` with the fields below. The other parts of a ledger line, `v`, `prev`, `doc` and `command`, are for checking the chain and recognising commands. Clients do not need them; `listLedgerEvents` shows them.

<!-- generated: frames 2:check.recorded -->
```text
event: ledger
id: 112.e14e9580f982d3f4
data: {"seq":112,"id":"01MAH22RFAEPS648R67SEM10PV","ts":"2026-12-23T09:00:26.474Z","type":"check.recorded","actor":{"family":"google/gemini","kind":"model","model":"gemini-helium","provider":"openai-chat","role":"auditor"},"data":{"check":"01MAH22RF7XMGTVXC55FM9RA8Y","target":{"claim":"01MAH22NJRND97N5YYNHMFCWVD","version":1},"code":"M-SUPPORT-AUDIT","verdict":"fail","flags":[],"reason":"partially_supported","issue":"scope"},"affected":{"claims":[{"claim":"01MAH22NJRND97N5YYNHMFCWVD","version":1,"document":"retrieval-grounding","label":"rejected","by":"M"},{"claim":"01MAH22NJRVSKYCJTFJAAF56FW","version":1,"document":"retrieval-grounding","label":"rejected","by":"D"}],"more":false}}
```
<!-- end of generated -->

- **`data.data`** is the view of the event for clients. Its fields have the names and types of the payload in `packages/schema`. The last column of the table lists what is left out, and which fields are added or replaced by something readable. The complete event is in `listLedgerEvents`.
- **`affected`** lists claims whose label or basis this event changed, at most 200, with `more: true` when there are others. In the example an audit rejects a paraphrase, and the inference built on it falls with it. Only while the connection is live. A cause and its new verdicts are separate events, often of separate commands: after a change of the glossary the claims it touches are `pending` at once, named with the event `glossary.updated`, and get their labels back when the checks have run.
- **`actor`** says who acted: the kernel, a model in a role, the human, a tool.
- `ts` is for display. Clocks jump; `seq` does not.
- Views of `check.recorded`, `audit.*` and `queue.item_created`, and `affected`, contain what the auditor said. They are for the person and must never be put into a message to the agent.
- A `check.recorded` about a claim has the `session` in whose history the version stands; without it the check counts for no branch. The recorded examples leave it out for the checks of an audit. That is a fault of the examples, which a server must not copy.
- `probe.recorded` always comes with `withheld: true` and empty `data`. A probe is a planted error that tests the auditor, and to see one during an audit would give it away. `audit.completed` has the totals.
- An event whose view would not fit into a frame, or could not be made, comes as `withheld.event`, also with `withheld: true` and empty `data`. `seq`, `id` and `affected` are those of the event, and `listLedgerEvents` has the event itself. Long texts are cut and never lead to this; it takes an event with a very long list.
- `workspace.observed` never says who changed a file, because nobody knows: it may have been the person or a program of the agent that escaped its run.

One example of every type is in [examples/events.sse.jsonl](examples/events.sse.jsonl).

<!-- generated: events -->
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
| `document.built` | A build is stored. A draft is written to `out/` right after this; release files only after the signature. | `build`, `document`, `branch`, `profile`, `targets`, `documentHash` | ir, report, files, labels, policy, algorithms; *documentHash* |

### Session and conversation

| Type | Meaning | Fields (`?` optional) | Left out; *added or replaced* |
|---|---|---|---|
| `session.started` | A session began. `autoConfirmPlan` is there only when the human chose in advance that the first plan needs no confirmation. | `document`, `roles`, `sandbox`, `tools`, `continues?`, `autoConfirmPlan?` | config, policy, instructions, prompts, plugins, algorithms; *tools* |
| `session.branched` | A session split off at an earlier event. With `asked` it is a conversation with a colleague: a session of its own that never becomes the document and is in no list of sessions or branches. | `document`, `parent`, `from`, `asked?` |  |
| `session.paused` | Work stopped. Read `getSession` for what is needed. | `reason`, `escalation?` |  |
| `session.resumed` | Work goes on. | `cause` (input, escalation_answered, plan_confirmed, query_confirmed, restart, user) |  |
| `session.ended` | The session accepts no more input. | `reason` (completed, step_limit, awaiting_human, error, user, superseded) | counts |
| `context.epoch_started` | The agent starts again from a digest. | `epoch`, `reason` (session_started, size, plan_changed, session_continued, refusal) | digest |
| `input.received` | A message for the agent. `input` is the event ID. Only `origin: user` is the human. With `agent` another model asks: it is the `actor`, and `asked` names its call. | `input`, `mode` (queue, steer), `origin`, `asked?`, `text`, `truncated` | *input, text, truncated* |
| `model.requested` | A model call began. Checker, extractor and auditor calls appear too. `inputs` names the messages the agent reads with this call and has not read before. | `call`, `attempt`, `role`, `model`, `family`, `inputs?` | provider, params, epoch; *inputs* |
| `model.responded` | A model call ended. No more deltas for this call and attempt. | `call`, `attempt`, `outcome` (ok, error), `stop?` (end, tool_use, length, refusal), `model?`, `family?`, `familyDeclared?`, `usage?`, `error?` | raw, responseId, status, unasked |
| `assistant.visible` | Text of the agent, linted. Replaces the deltas of the call. With `cut`, the model reached its length limit in the middle. | `call`, `content` (WorkText), `cut?` | text, markup, unbound; *content, cut* |
| `escalation.raised` | The agent asks and waits. | `escalation`, `kind` (infeasible, no_access, decision, question), `message` (WorkText), `claim?` | options; *message* |
| `escalation.answered` | The human answered. | `escalation`, `option?` | answer |

### Tools and workspace

| Type | Meaning | Fields (`?` optional) | Left out; *added or replaced* |
|---|---|---|---|
| `tool.called` | A tool call began. | `invocation`, `call`, `tool`, `summary` (WorkText) | toolCallId, arguments; *summary* |
| `tool.completed` | A tool call succeeded. | `invocation`, `durationMs`, `refs` | output, content; *refs* |
| `tool.failed` | A tool call had begun and failed. | `invocation`, `reason` (exception, timeout, aborted, interrupted, result_not_stored, sandbox_failed, network_refused, manifest_failed), `durationMs?` | content |
| `tool.denied` | A tool call was refused before it had any effect. | `invocation`, `reason`, `durationMs?` | content |
| `exec.started` | A shell command began in the sandbox. | `run`, `command`, `dir`, `invocation?` | sandbox, env, before, timeoutMs, memoryLimited; *command* |
| `exec.completed` | A shell command ended. `changesOmitted` counts changed files that `changed` does not list; `leftovers` counts processes that had to be killed after it. | `run`, `timedOut`, `durationMs`, `changed`, `truncated`, `exit?`, `signal?`, `stopped?` (timeout, aborted, disk_low, memory), `leftovers?`, `changesOmitted?` | after, stdout, stderr, dropped; *changed* |
| `workspace.written` | A file in `work/` was written by a tool or restored. `blob` is the name for `getBlob`, not the hash of the file. | `path`, `by` (ws_write, ws_edit, restore), `blob` | before; *blob* |
| `workspace.observed` | Files in `work/` changed outside the tools, and nobody knows by whom. With `at: recovery` the changes may come from the interrupted command `run`. | `changed`, `at` (session_start, before_exec, recovery), `run?`, `changesOmitted?` | manifest, changes; *changed* |

### Sources

| Type | Meaning | Fields (`?` optional) | Left out; *added or replaced* |
|---|---|---|---|
| `search.performed` | A search ran. A registry in `undetermined` did not answer. | `trace`, `query`, `registries`, `found`, `undetermined` | filters, results, responses; *found, undetermined* |
| `source.registered` | A work entered the project. | `source`, `title`, `via` (registry, library, web) | aliases, csl, cslOrigin, versions, responses; *title* |
| `source.merged` | Two IDs turned out to be one work. | `from`, `into`, `reason` (published_version, duplicate, human) | responses |
| `snapshot.stored` | Bytes of a source were stored. | `snapshot`, `source`, `readAs`, `origin`, `access`, `bytes`, `degraded?` (no_open_access, extraction_failed, js_required, unreachable) | content, readVersion, url, finalUrl, fetchedAt, contentType, license, redistributable, attempts; *snapshot* |
| `snapshot.extracted` | Text was extracted, or not. A later one for the same snapshot replaces it. | `snapshot`, `outcome` (ok, failed), `reason?` (timeout, crashed, invalid_output, worker_unavailable, unsupported, too_large, out_of_memory), `unsandboxed?` | text, structure, extractor, hidden |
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
| `check.recorded` | A check ended. Not every result counts (README 4.6). For the human only when `code` is `M-SUPPORT-AUDIT`. | `check`, `target`, `code`, `verdict`, `flags`, `reason?`, `issue?`, `score?`, `reinstated?` | algorithm, inputs, responses, method, resolved, runs, numbers |
| `probe.recorded` | One control probe was answered. Always `withheld`: the altered statement is not a claim, and the totals come with `audit.completed`. |  | probe, audit, kind, control, of, statement, fragments, verdict, issue, call |
| `audit.started` | An audit was accepted and will run. `total` counts claims and probes together. The event ID is the ID of the job. | `audit`, `document`, `trigger` (submit, release_gate, manual), `total` | seed, auditor, prompt, claims, probes; *total* |
| `audit.completed` | An audit ended. | `audit`, `outcome` (completed, aborted), `verdicts`, `probes`, `gap` | controls |

### Review and release

| Type | Meaning | Fields (`?` optional) | Left out; *added or replaced* |
|---|---|---|---|
| `release.started` | A run of the release gate was accepted. The event ID is the ID of the job. Without a later `release.gated` the run was interrupted or cancelled. | `release`, `document` |  |
| `release.gated` | A release gate ended. `obligations` is their number. | `release`, `document`, `build`, `outcome` (ready, blocked), `obligations` | ir; *obligations* |
| `release.sampled` | Claims were drawn at random for the human to review: `size` out of `population`. They are added to earlier ones of the same release. | `release`, `population`, `size` | seed, claims; *population, size* |
| `release.signed` | The human signed. The files of `build` are published as they are. | `release`, `document`, `build`, `documentHash` | ir, statement; *documentHash* |
| `bundle.exported` | A bundle was written to `bundles/`. | `file`, `sha256`, `bytes`, `format`, `profile` (draft, release, check-bib), `document?`, `release?` | head, included |
| `queue.item_created` | Something needs the human. | `item`, `document`, `priority`, `kind`, `claim?`, `source?`, `check?` |  |
| `human.decided` | The human decided. Fields depend on `decision`. | `decision`, `claim?`, `version?`, `item?`, `check?`, `source?`, `release?`, `obligation?`, `plan?`, `files?`, `services?`, `roles?`, `destinations?` | config, on, against, origins, comment, observed, reason, replaces |

### Service

| Type | Meaning | Fields (`?` optional) | Left out; *added or replaced* |
|---|---|---|---|
| `ledger.lock_recovered` | The previous server did not stop cleanly. | `pid`, `startedAt?` |  |
| `ledger.recovered` | The end of the ledger was repaired. With `lost`, a person accepted that confirmed events are gone: the ledger once ended at `lost.head`, and numbers from `lost.from` on are used again. With `unprovenEnd`, a person accepted that nothing proves the ledger was complete here. | `removedBytes`, `lost?`, `unprovenEnd?` | removedSha256; *lost* |
<!-- end of generated -->

`bibliography.recorded` exists in `packages/schema` as well, but only in the separate ledger of a bibliography check. It never appears on this stream.

## 9. What to read after an event

React by reading a projection again, not by computing it. Wait 100 ms after the first event to collect the ones that follow, send at most one request per projection at a time, and send `If-None-Match` where the last answer had an `ETag`. Read only what is on the screen. If an answer has an older `cursor` than the copy the client holds, it arrived late: drop it.

Two things hold after every event, besides what the table says:

- Whatever `affected` names is read again.
- An open release is read again (`getRelease`) after every event that can make it `stale`: these are marked with ® in the table, and all events with `affected`. A release that is no longer on the screen need not be read.

| After | Read or do |
|---|---|
| `project.initialized`, `handle.issued`, `bibkey.assigned`, `probe.recorded` | nothing |
| `config.recorded`, `policy.recorded`, `glossary.updated` ® | `getProject`, and `getSettings` when open |
| `document.created` | `listDocuments` |
| `document.branch_selected` ® | `getDocument`, `renderDocument` |
| `plan.recorded` | `getPlan` when it is on the screen |
| `plan.confirmed` | `getPlan`, `getSession` |
| `session.started`, `session.branched` | `listSessions` |
| `session.paused`, `session.resumed`, `session.ended`, `escalation.raised`, `escalation.answered` | `getSession` |
| `context.epoch_started` | add a line to the conversation |
| `input.received` | add it to the conversation |
| `model.requested` | mark the messages in `inputs` as read |
| `model.responded` | end of live text; on `outcome: error` discard it |
| `assistant.visible` | replace the live text of `call` |
| `tool.called` | add an activity line |
| `tool.completed`, `tool.failed`, `tool.denied` | complete the line. For `write_section`, `revise` and `shell` read the newest page of `listSessionItems`: only there are `diagnostics`, `exit` and the changed files |
| `exec.started` | `listShellRuns` |
| `exec.completed` | `listShellRuns`, `getWorkspace` |
| `workspace.written`, `workspace.observed` | `getWorkspace` |
| `search.performed` | `getSearch` when opened |
| `source.registered` | `listSources` |
| `source.merged` | `listSources`; follow `into` |
| `snapshot.stored`, `snapshot.extracted`, `fragments.segmented` | `getSource` when open |
| `claim.asserted` ® | `renderDocument` |
| `claim.revised`, `claim.retracted` ® | `renderDocument`, `getClaim` when open |
| `claim.parked`, `claim.escalated` | `getClaim` when open |
| `check.recorded` ® | what `affected` names; `getSource` for a source |
| `audit.started`, `audit.completed`, `document.submitted`, `document.built`, `release.started` ® | `getDocument` |
| `release.gated`, `release.sampled` | `getRelease` |
| `release.signed` | `getRelease`, `getDocument` |
| `bundle.exported` | `getDocument`, `getRelease` when open |
| `queue.item_created` | `listQueue`. The items of an audit may come before it ends, and right after `audit.completed` |
| `human.decided` ® | `listQueue`, `getClaim` when open; for `choose_models` `getSettings` and `getProject` |
| `ledger.lock_recovered` | tell the human once |
| `ledger.recovered` | tell the human once; with `lost` or `unprovenEnd`, say what it means |

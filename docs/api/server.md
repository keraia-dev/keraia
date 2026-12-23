# Notes for the author of the server

What a client does not need to know. The behaviour a client can see is in [README.md](README.md), [events.md](events.md) and [openapi.yaml](openapi.yaml); a server has to keep all of it. This file adds how the server protects itself, how fast it has to be, how it treats the ledger, and why the API is built this way.

## 1. Security

### 1.1. What is protected, and from whom

The server runs as the user and trusts processes of the same user as much as the user's shell does. It defends against other accounts on the machine, web pages in the user's browser, the agent and the commands it runs in the sandbox, and hostile text from papers, web pages, registries and models. It does not defend against malware with the rights of the user: that could edit the ledger directly, which the hash chain, the signature and the exported bundle make visible, not impossible.

### 1.2. The Unix socket

- The folder has mode 0700; the socket, `server.json` and the token have 0600. The server sets its umask before it binds; with the usual one the socket came out as 0755 (*measured*). A folder that is open to others or belongs to somebody else is refused at the start.
- A stale socket file is removed only while the server holds the lock. The lock proves that no server listens there, so nobody has to connect first.
- The sandbox profile of the agent's shell must deny the folders `.keraia/` and `out/`, the socket and local TCP ports.
- The rules for headers apply here as well, because people forward sockets to ports. `Host` is exactly `localhost`, and a request with an `Origin` is refused.

### 1.3. TCP

Off by default. `--tcp <port>` binds `127.0.0.1` and `::1`, both or neither. There is no option for other addresses. Everything is allowed over TCP that is allowed over the socket, decisions of the human included.

Every request passes these checks in this order, `getHealth` included:

1. `Host` is exactly `127.0.0.1:<port>`, `[::1]:<port>` or `localhost:<port>`, otherwise `421 bad_host`. This stops DNS rebinding.
2. `Origin`, if present, is in the list given at the start with `--allow-origin`, otherwise `403 origin_refused`. The list is empty by default. `Sec-Fetch-Site: cross-site` is refused too.
3. `Authorization: Bearer <token>` matches, otherwise `401 token_required`. The server makes a random token of 256 bits at each start and writes it to `.keraia/run/token` with mode 0600. A preflight of an allowed origin is answered before this step, because a browser sends no token with it.
4. The path exists and has this method, otherwise `404` or `405`.
5. `X-Keraia-Client` is present, otherwise `403 client_header_required`.

The product decision says "no authentication", and for the socket there is none. A TCP port is open to every account and every container on the machine that shares the network, and nothing tells the server who calls. The token gives it the protection the socket has through file permissions. The user never sees it.

Answers carry `X-Content-Type-Options: nosniff`, `Content-Security-Policy: sandbox; default-src 'none'`, `Cross-Origin-Resource-Policy: same-origin`, `Referrer-Policy: no-referrer`. There are no CORS headers unless an origin is allowed.

### 1.4. Paths

Requests name files relative to the project. A path is refused if it is absolute, contains `..`, an empty part, a backslash, a control character or a colon in its first part, or if the file it reaches is not a regular file below the allowed folder. Restoring writes only below `work/`, verifying reads only files directly below `bundles/`. No operation takes an absolute path or runs a command. The agent can read neither `.keraia/` nor `out/`, not with its tools and not with its shell.

### 1.5. What a compromised client could do

Whoever can speak to the socket is the human, as far as the server can tell.

| It can | It cannot |
|---|---|
| Read everything in the project, including passages of papers. See which hosts get text, and the names of variables with keys | Read keys |
| Sign, accept, override, release | Do so without a trace: each act is an event with time and content hash |
| Choose a model server of its own, which then gets the texts, and the key of a variable it names unless the catalogue assigns that one to a service | Do so without a `choose_models` in the ledger, or for a session that is running |
| Spend money by starting sessions and audits | Make a failed deterministic check pass, or accept a claim with a failed binding check |
| Tell the agent anything, including what the auditor said | Change or remove an event that is recorded |
| Write old versions back into `work/`, build into `out/` | Run commands, write elsewhere, or choose what is executed |

That it can tell the agent anything is why clients never put an answer marked `x-keraia-exposes` into a message.

## 2. Speed

Measured figures come from throwaway programs on one machine: Apple M2 Pro, 10 cores, 16 GB, macOS 27.0.1, Bun 1.4.4. Other work kept the load average between 35 and 780, so elapsed times are pessimistic and scatter; processor times are steadier. They show orders of magnitude, not promises. Nothing here was measured on Linux.

### 2.1. What the machine can do

| What | Result (*measured*) |
|---|---|
| Append 700 bytes and call `fsyncSync` in Bun | 0.03 to 0.04 ms median. This does not reach the disk, see section 3 |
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

### 2.2. Budgets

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

**Load test.** A ledger of 100,000 synthetic events. Eight clients follow the stream, one more stops reading. The writer adds 200 events per second in about 20 commands for 60 seconds, then 5,000 events in two commands. Meanwhile 20 queries per second in the mix of the document and queue screens, one decision per second, two jobs. Then all clients drop and return at the same moment. It passes when every healthy client has seen every `seq` exactly once and in order, the budgets hold, the stalled client has cost no more than 1 MiB, and memory returns to within 20% of its start.

### 2.3. Limits and waiting times inside the server

The limits a client meets are in `README.md`, section 8. These are not visible from outside:

| Limit | Value | When it is reached |
|---|---|---|
| Replays at the same time | 4 (from the measurement above) | the stream waits; `hello` arrives at once |
| Shared buffer for recent frames | 4,096 frames | a slower client is served from the ledger |
| Text deltas | joined for 50 ms or 4 KiB | none |

| Who waits for what | How long | Then |
|---|---|---|
| Launcher for a server that starts | as long as `progress.done` grows; 30 s without a step | `server_unresponsive` |
| Server for the rest of a request body | 20 s | the connection is closed |
| Server for a connection that takes no bytes | 60 s | the connection is closed |
| `keraia stop` for running work | 10 s, and 1 s after killing it | open work is recorded as interrupted at the next start |
| `listServices` for a local model server | 2 s, all servers at once | `not_running` or `no_answer`; the others are listed |
| `askService` for a provider or a client | 15 s | `unreachable` or `no_answer`; a client that was started is killed |

## 3. The ledger: growth, sync, memory

**Growth.** A line has about 700 bytes (*measured* on synthetic data). One section with its searches, readings, checks and audits takes about 2,500 to 3,000 events and 2 MB (*estimated*). So 10^5 events are a few dozen sections, a large review. 10^6 is ten of those in one project, the most this design plans for.

**Memory.** At 10^6 events, holding every event as an object takes more than a gigabyte. The server keeps projections and an index of line offsets, and reads old events from the file.

**Sync.** Bun's `fsyncSync` on macOS hands the data to the drive but does not make the drive write it. A power cut can then take the last events, although clients have seen them. The fix is `F_FULLFSYNC`, called through `bun:ffi` and passed to the ledger as its `sync`; the figures above were measured that way. Until the server does so, `health.ledger.durability` is `os` and `status.warnings` has `durability_os`. With it the value is `device`.

**One command, one write, one sync.** The server writes the events of a command together and syncs once. Commands do not share a sync. At 3 ms each this allows about 300 commands per second, far more than one person and their agents cause. Work in the background puts several results into one command: an audit records a batch of verdicts, not each one alone. A decision that arrives meanwhile is written next.

The write and the sync block the server process. On a healthy disk nobody notices. When the disk hangs, everything stops, heartbeats too, and clients reconnect after 45 s. There is no time limit after which a write counts as failed, because nobody can know that before the disk answers.

When a write or a sync fails, the command gets `outcome_unknown`, nothing is published, and the server becomes `read_only` until it is restarted: the state of the file is unknown, and trying again could report success for lost data. This holds for a full disk, too.

## 4. The stream

1. Publish after the sync, in the order of the ledger. An event that cannot be converted to its view is sent with `withheld: true` and empty `data`, and logged. It must not stop the stream.
2. Encode a frame once and share it. A connection keeps a position in the shared buffer of 4,096 frames.
3. Switching from replay to live has no gap and no repetition: read the ledger up to the end, then check under the same lock that nothing was added before joining the buffer.
4. A connection outside the buffer gets `behind` and goes back to the file. At most 4 connections read history at the same time; the others have had their `hello` and wait.
5. Join deltas of one call for up to 50 ms or 4 KiB. Drop `delta` and `progress` first when a connection is slow. Keep only the latest `session`, `job` and `status` frame per subject.
6. Never drop a `ledger` frame, and never close a connection because it is behind. Close it when it has taken no bytes for 60 seconds.
7. Cut long texts so that a frame stays within 65,536 bytes, at a code point boundary, with `truncated: true`.
8. `heartbeat.head` is the last position queued on that connection, never the end of the ledger while something is still missing.
9. A new event type without a view reaches clients as `withheld`. Tests must fail when a type of `packages/schema` has neither a view nor a decision to withhold it.

**Slow clients and storms.** Frames are encoded once and shared. A connection holds a position, not a queue of its own. When it falls out of the shared buffer, it gets a frame `behind`, the server goes on from the ledger file, and a second `caught_up` ends that. In between the client knows that its screens may be out of date and offers no approvals (`events.md`, section 5.3). A client that reads slowly gets no `delta` and `progress` frames, which are never needed. Only a connection that takes no bytes for 60 seconds is closed.

The design specification closes the connection after 4,096 frames instead. A burst of 20,000 events overran that and threw out healthy clients too (*measured*).

After a restart all clients return at once. The random wait of `README.md`, section 6.2, spreads them, four replays run at a time, and `hello` comes immediately, so that nobody gives up and makes it worse.

## 5. Duties that follow from the rules for clients

**What became of a command** (`README.md`, section 4.2).

- Look the key up before anything else that can refuse the command, except admission. Only a refusal after that may say `applied: "no"`. What is refused for its form before, such as bad JSON, a wrong content type or a body that is too large, may say `no` as well: all attempts with one key have the same body, so none of them was recorded. The shape of the body is checked after the key, because an older version of the server may have accepted it. A refusal at admission says `not_by_this_attempt`.
- `read_only` says `not_by_this_attempt`, also when the server has looked the key up and did not find it. After a failed write the file may hold events that this process does not know.
- `getCommand` answers from the projection of keys. It answers `unknown` while the first request with the key is still being carried out, while the job of a command has not recorded anything although its operation can, and for every key it does not know while the server is `read_only`, whatever the reason.
- When it answers `not_recorded`, it remembers the key as closed until the process ends, and a request with that key gets `idempotency_key_reused`. This is a set in memory, not an event. A restart needs no memory of it: a request that was on its way to the old process ends with it.
- It has request slots of its own, so that the question can be asked when the server is busy.

**The launcher** (`README.md`, section 3.4). It reads keraia.toml once, and the values it prints, their hash and the settings the server then uses come from these same bytes. Otherwise somebody could swap the file between the yes and the start. If the hash in `--trust` does not fit the file, it asks again. The line it prints is the only output with such values: they are not logged, and `Project` does not repeat them.

**Text** (`README.md`, section 4.5). The replacement of glyphs and look-alikes belongs in the one function that makes a `DisplayText`. Only the code that writes the segments `kernel_mark` and `status` goes around it. Both replacements keep the number of code points, so offsets stay valid.

**Signing against the auditor** (`README.md`, section 6.7). Compare `against` with the verdict that counts under the same lock that appends the decision. `packages/schema/EVENTS.md` has the rule that `verify` checks afterwards.

**Sentences without a source.** An agent could get a fact past the labels by writing it as a sentence of the author. So every claim of the kind `authorial`, section titles included, needs a `sign` for its present version before a release:

- It gets a queue item, `authorial_digits` if it has the flag `digits` and otherwise `authorial`, with priority 1 like conclusions. A new version gets a new item.
- While the signature is missing, the gate reports `unsigned_digits` or `unsigned_authorial`, one obligation for each claim. It can only be met by a decision on the claim, never by `acknowledge`. This belongs to the floor of the kernel: no setting of the policy switches it off.
- The label does not change. It stays `authorial`, signed or not, and the signature is in `decision` and in the basis.
- The signature on a section title says that it suits what stands under it. So it lapses when the agent writes, rewords or withdraws a statement of that section: the title comes back into the queue under the same kind, and the next `sign` names the old one in `replaces`.

- Compare `origins` of the request with the flags of the version under the same lock as `against`, and record it with the decision. A signature without it does not count, so the claim would stay in the queue.

**The title of the document** is no claim and has no item. A person answers for it by confirming a plan that has this title. If nobody has, because the kernel confirmed the plan (`autoConfirmPlan`), a release owes `unsigned_plan` with `resolve: "decide"` and the `plan`. `confirmPlan` on that plan without edits records `human.decided` with `sign_plan` and nothing else. With edits, or a second time, it is `plan_already_confirmed`.

**Statements that a search found nothing.** The kernel can prove that a search was made and what came back, not that it was the right search, and it was the agent who judged the records. So a claim of the kind `absence` with the label `verified` needs a `sign`, too:

- Its `meaning` is `vouches_for_absence`, never `vouches_for_sentence`: the kernel wrote the sentence, and the person has to look at the searches. A claim that names another search is another version and needs another signature.
- It gets a queue item of the kind `absence`, with priority 1, behind `authorial`. The gate reports `unsigned_absence`, which only a decision on the claim resolves, never `acknowledge`.
- Every item about such a claim, also one of another kind, has all searches in `traces`, complete and in the order of the claim. If one of them cannot be shown, do not offer `sign`: the person would vouch for something they have not seen.
- A registry that did not answer stands there with `undetermined` and without a number. It must not look like a registry that found nothing.

**Choosing the models** (`README.md`, section 6.8). The cases SETTINGS-01 to SETTINGS-26 in `docs/server/edge-cases.md` have the details. The rules behind them:

- The server holds the settings in force in memory, read once at the start. `createSession` binds to these and never to the file. Only a start and `applySettings` replace them.
- Applying is one synchronous step: compute the preview again, compare `consent`, replace the file by a rename, append in one batch `config.recorded`, if the public part differs from the last one, and `human.decided`, which names it, store what is allowed on this machine, replace the settings in memory. In this order a crash can leave lines in the file without a consent, never a consent or a sending without a record. The next start then asks, like for every edit by hand.
- The file is changed as text. Parse the result before the rename and compare it with what was wanted: all other settings equal, and all other lines byte for byte. If the editor cannot do that, for example for an inline table, the preview says `file_not_editable`, and its `changes` are the lines for the person.
- An entry of `[models]` is never changed. A new choice adds one or uses an equal one. So a session finds its entry again after a restart, and the comparison of RUN-28 looks at the entries of the session's own roles only.
- `revision`, `consent` and the address go into no event, no log line and no hash that is recorded: a short file with a private address could be guessed from its hash.
- An unknown model at a service of the catalogue gets no `capabilities`: what the service documents in general holds, and a declaration would win over that. At an address of the person's own nothing is known, and a generator or a colleague without tools or a schema could not take a single turn. There `capabilities = { tools = true }` is written, and the preview shows it as an assumption nobody has checked. If it is wrong, the first turn fails and says so. Beside a local `service` the same line is written if the server on this computer has reported the ability itself, as Ollama does: its models are not in the catalogue. The preview then names that server in `reportedBy`.

**The sample.** `sample.errors` counts the claims a person answered with `reject`, `retract` or `request_revision` while they were in the sample. A correction later does not lower it, because the number stands for how often the auditor had passed something wrong.

## 6. Providers and registries

Each provider and each registry has its own limit for simultaneous calls. A 429 from outside pauses all calls to that address until the time it names, or with doubling random waits, for all roles together. The generator goes first, then the colleague it asks, the extractor, the checker and the auditor. If the pause is longer than anybody waits, all but the generator are turned away at once; the writer that waits for a colleague then goes on without it. Nothing is skipped to save time: a check that could not run is `pending` or `inconclusive`, never `pass`. If the cause was technical, `startAudit` asks again.

## 7. Room to grow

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

## 8. Decisions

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
| One sync per command | One writer, one person: 300 commands per second are enough. A shared sync would need every answer to wait for a group | Batching: faster on paper, and one failed sync leaves many commands unclear |
| `X-Keraia-Seen` on every command | A decision must not reach a ledger the person has never seen | Checking it only when the stream opens: a command sent just after a restore would slip through |
| `behind` as a frame of its own | A client that lags shows old labels and does not know it | Saying nothing: an approval on an old screen would be refused, but the person would have read the wrong text |
| Launcher errors carry the command that solves them | One rule in the client instead of a screen per code | A table of remedies in every client |
| Foreign messages are never delivered | Nobody at this machine wrote them | Asking for each one: an operation and a screen for a rare case |
| No automatic restart of jobs and sessions | They cost money, and the human may be away | Resuming everything after a crash |
| `POST /v1/releases` returns a job | A gate asks models and registries; it takes minutes | The synchronous answer of the specification |
| A slow client reads on from the ledger | Nobody loses anything, and memory stays bounded | Closing at 4,096 frames (section 4) |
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
| A question about a key: `getCommand` | After a restart, repeating an approval could sign for the first time, without a key press | Only repeating: right for messages, wrong for signatures |
| `not_recorded` closes the key | Otherwise the lost request could arrive a moment later, and the statement would have been false | Saying "not recorded so far": nobody can act on that |
| Three values in `applied` | "This attempt did nothing" and "nothing is recorded" are different statements, and people were told the wrong one | Two values and a rule in prose |
| `against` names the verdict that is overruled | A signature must not lift a verdict that arrived after the person had read | `basis` alone: it proves what was shown, not that the person knew they contradict the auditor |
| The choice of models lives in keraia.toml only | One place, which people can read, edit and keep under version control | A store of its own beside the file: two truths |
| `applySettings` repeats the request and adds the hash of the preview | It works after a restart, and the server has nothing to remember | A preview with an ID on the server: state that expires, and an approval that says only "number 7" |
| The consent is a `human.decided`, not a new event | It is an act of the person, like the others there, with the same actor and the same place in the bundle | `config.recorded` with the person as actor: it has no place for what may be sent, and it stays the same when only a private field changes |
| Listing starts no client of a vendor | Such a program can contact its vendor when it starts, and Keraia cannot prevent that. The person asks for it | Showing the sign-in at once: convenient, and "nothing is sent while listing" would be false |
| Only models and roles can be changed | A screen needs them. Everything else in keraia.toml is changed rarely and by hand | A general editor for settings |
| The person types digits of `basis` | They cover the statement and the files. The hash of the document stays the same when a list in the statement changes | Digits of `documentHash` |

## 9. How this relates to the rest of the repository

### 9.1. Differences from the design specification

The design specification (section 10) lists routes and leaves details open. This contract differs where the details showed a problem.

| Specification | Here | Why |
|---|---|---|
| `events?after=<seq>&follow=1` | `after` takes a cursor; the stream always follows | Section 8. Reading without following is `listLedgerEvents` |
| A client more than 4,096 frames behind is disconnected | It continues from the ledger | Section 4 |
| `POST /v1/releases` answers with obligations | It returns a job and the ID of a release | It takes minutes |
| `POST /v1/sources/{id}/confirm` | `recordDecisions` with `override` for the claims that cite it | The route records one decision per citing claim, so for a source nobody cites yet it would answer "done" and record nothing |
| The client header on commands in TCP mode | On every request, on both transports | Section 1.3 |
| Authorial sentences are covered by the signature under the release; only those with a number need one of their own (its section 9.5) | Each needs its own | Section 5: otherwise a fact without a source passes in a long list |
| No authentication | None on the socket, a token on TCP | Section 1.3 |
| Batch export flags in snake_case | camelCase, like every other field | One style |
| Every changing method records an event with the human as actor | `cancelJob`, `verifyBundle` and `checkBibliography` record nothing themselves; the events of jobs have the kernel or a model as actor | They change nothing in the project, or the human only started the work |
| No route | `getCapabilities`, `getCommand`, `getProject`, `listSessions`, `listSessionItems`, `resumeSession`, `decideQuery`, `listDocuments`, `listClaims`, `listSearches`, `getSearch`, `getBlob`, `getRelease`, `verifyBundle`, `checkBibliography`, the five operations for settings, jobs, `listShellRuns`, `listLedgerEvents` | The screens of its section 10.4 or a flow need them |

### 9.2. How it uses `packages/schema`

`tools/api-contract` compares the two: event types, copied enumerations and patterns, and every field of every event view. What a view leaves out or adds is listed with the event (`x-keraia-omits`, `x-keraia-adds`). What the comparison cannot see:

1. **IDs.** The ledger names events by hash in `replaces` and, in the statement of a signature, in `decision`, `overrides` and `signedPlan`. The API uses the ULID of the event everywhere, and the server translates.
2. **Several texts in a turn.** `assistant.visible` is recorded for every response with text, also when tools follow. Otherwise text between tool calls would vanish after a reload. A text cut off by a length limit is recognised by `stop: "length"` of its model call; the API shows it as `cut`.
3. **Edited plans.** An edit by the human is a `plan.recorded` with a new ID and the human as actor, followed by `plan.confirmed`.
4. **Project ID.** The `id` of event 0.
5. **Labels.** The projection of the kernel adds `pending`, and no label for a retracted claim. The API shows the latter as `state: "retracted"` with `label: "rejected"`, so that a client that ignores the state errs on the safe side. `document.built` contains neither.
6. **Premises** are recorded without versions. The API shows the versions in force, and the basis covers them. A premise that was revised after its inference fails the inference (`premise_revised`).
7. **The render model** (`Render`, `RenderSegment`) is the JSON form of the one in `packages/kernel/src/document`.
8. **Auditor calls** (`model.requested`, `model.responded`) are recorded without `session`, so that they are not part of the history of the generator.

9. **Requests nobody asked for.** The client of a vendor can send some by itself. `model.responded.unasked` counts them, and the API adds that number to `unknownCalls` of the role.
10. **Conversations.** A `session.branched` with `asked` begins a conversation with a colleague and no branch. Its events have the document in `doc`, so whoever makes lists of sessions, branches or claims leaves them out by `asked`.
11. **The statement.** `release.signed` has references only. The API fills in the claims, the verdict that was overruled, and who decided, when and why. The lists are the same eleven.

Two gaps in the event format are bridged for now:

- **Accepting a ledger from elsewhere** (`README.md`, section 3.4) is kept outside the project only. The ledger itself does not say from which event on this machine vouches for it.
- **Files of unknown origin.** A file that appeared in `library/` while a shell command ran is not imported (`origin_unknown`), because the agent could have made it. There is no act yet by which a person vouches for such a file. Until there is one, the person copies it again while no command runs.

### 9.3. Edge cases

`docs/server/edge-cases.md` lists the cases a server must handle and uses the names of this contract. The older files in `docs/server/edge-cases/` were written before it and have names of their own: `ledger_incomplete` is `ledger_torn` here, `ahead_of_ledger` and `different_history` are `history_diverged`, `shutting_down` is `stopping`, `commit_unknown` is `outcome_unknown`. No cursor expires. Where they differ otherwise, the catalogue and this contract win.

## 10. Notes from measuring

Found while measuring, on Bun 1.4.4 and macOS:

- No headers go out until the first byte of a streamed body is written. Send `hello` at once.
- A stream of `type: "bytes"` takes over the buffer it is given. A frame encoded once and sent to several clients needs a copy per connection, otherwise the second one fails with "chunk ArrayBuffer is zero-length or detached".
- The default idle timeout closed a silent stream after about 12 seconds (*measured* twice), and `server.timeout(request, 0)` did nothing on a Unix socket. Set `idleTimeout` on the server to 60.
- `URL` resolves `..` in paths before the router sees them, but keeps `%2F`. Decode each segment once, after routing.
- `maxRequestBodySize` answers 413 without a body.
- Binding fails with `EADDRINUSE` for a stale socket file and for a live one alike. The lock decides which it is.
- `packages/kernel/src/core/ledger.ts` keeps all events in memory. That is fine up to some 10^5 events and misses the budget of section 2.2 at 10^6.

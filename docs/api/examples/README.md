# Recorded session

**Synthetic.** Nothing here was recorded from a real server, model, registry or paper. A script simulated one session: works, authors, passages, model names, hashes and times are invented. The DOIs use the prefix `10.5555`, which is reserved for examples and resolves to nothing. Do not quote any sentence from these files as a finding. The auditor has the name of the real default model, `gemini-helium`. It was never asked: its verdicts, probe counts, times and tokens are invented like everything else and say nothing about that model.

What is real is the form. Every ledger event was written by the ledger of the kernel, which checks each one against `packages/schema` and chains the hashes. Every body and every frame is valid against [openapi.yaml](../openapi.yaml), with undocumented fields treated as errors.

It is simpler than a real session in two ways. A real claim has about a dozen rule checks, here it has a few. And a raw ledger line of a command has a field `command`, which the lines here leave out.

<!-- generated: fixture files -->
| File | One line is | Lines |
|---|---|---|
| `session.http.jsonl` | One request with its response, in order | 35 |
| `session.sse.jsonl` | One frame that the server published, in order | 238 |
| `session.state.jsonl` | A change of the answer to one query | 489 |
| `more.http.jsonl` | One request with its response, for operations and errors the session does not touch | 85 |
| `events.sse.jsonl` | One `ledger` frame for each event type, then one of each other kind | 66 |
<!-- end of generated -->

## The story

A person asks how retrieval affects unsupported statements. The agent proposes a plan; the person narrows the years and confirms. The agent searches (one of two registries does not answer), reads two works, and writes a section of six claims. Two of them have no source: the title and the last sentence. While it reads the second work, the stream breaks, and the client resumes. During the audit the client falls behind for a moment (`behind`, then another `caught_up`).

The auditor rejects one paraphrase, and the inference built on it falls with it. The person signs the title and the sentence without a source: marked on one screen, one request each. Then they send the paraphrase back. The agent corrects it and writes the inference anew, and a second audit accepts the paraphrase. Meanwhile the person tries to sign the new inference with what was on the screen before that audit: a conflict, nothing recorded. After another look they sign it, and then the corrected paraphrase, which nobody else has to approve but which was changed after an audit.

The release gate asks for a review of its random sample. The person reviews it, the gate passes, the person signs, and files and bundle are written. At every moment the queue has the next step of the story as its first item.

<!-- generated: story of the session -->
| n | Request | Answer |
|---|---|---|
| 1 | `GET /v1/health` | 200 |
| 2 | `GET /v1/project` | 503 `starting` |
| 3 | `GET /v1/health` | 200 |
| 4 | `GET /v1/capabilities` | 200 |
| 5 | `GET /v1/project` | 200 |
| 6 | `GET /v1/documents` | 200 |
| 7 | `GET /v1/events` | 200 |
| 8 | `POST /v1/sessions` | 201 |
| 9 | `POST /v1/sessions/…/input` | 202 |
| 10 | `GET /v1/sessions/…` | 200 |
| 11 | `GET /v1/plans/…` | 200 |
| 12 | `POST /v1/plans/…/confirm` | 200 |
| 13 | `GET /v1/events` | 200 |
| 14 | `GET /v1/documents/retrieval-grounding/render` | 200 |
| 15 | `GET /v1/queue` | 200 |
| 16 | `GET /v1/queue` | 200 |
| 17 | `POST /v1/human/decisions` | 200 |
| 18 | `POST /v1/human/decisions` | 200 |
| 19 | `GET /v1/claims/…` | 200 |
| 20 | `GET /v1/fragments/…` | 200 |
| 21 | `POST /v1/human/decisions` | 200 |
| 22 | `GET /v1/claims/…` | 200 |
| 23 | `POST /v1/human/decisions` | 409 `decision_conflict` |
| 24 | `GET /v1/claims/…` | 200 |
| 25 | `POST /v1/human/decisions` | 200 |
| 26 | `POST /v1/human/decisions` | 200 |
| 27 | `POST /v1/releases` | 202 |
| 28 | `GET /v1/releases/…` | 200 |
| 29 | `GET /v1/queue` | 200 |
| 30 | `POST /v1/human/decisions` | 200 |
| 31 | `POST /v1/releases` | 202 |
| 32 | `GET /v1/releases/…` | 200 |
| 33 | `POST /v1/releases/…/sign` | 200 |
| 34 | `GET /v1/jobs/…` | 200 |
| 35 | `GET /v1/documents/retrieval-grounding` | 200 |
<!-- end of generated -->

## The mock

`mock.ts` plays this session for a client. It has no dependencies and nothing to install: Node 24 or Bun runs it as it is.

```sh
mkdir -p /tmp/example-review && touch /tmp/example-review/keraia.toml
node docs/api/examples/mock.ts run /tmp/example-review
```

It writes `.keraia/run/server.json` into that folder, listens on the socket named there, and prints every request with its answer. `--speed=10` plays ten times as fast, `--smooth` leaves out the break and the lag, `--heartbeat=1000` shortens the pause between heartbeats. With `--first-run` no role has a model yet, and `createSession` is refused until the generator has one.

**What it does like a server.** It serves the stream from any position, so a client can disconnect, resume and repair a gap wherever it likes. It answers queries as of the present moment: labels, queue, conversation, live text, jobs. It keeps idempotency keys, answers `getCommand`, and compares every approval with the present `version`, `basis` and `against`. `project.root` is your folder. The agent works without waiting for anybody, until the story needs the person.

**What it does not.** It knows one story. The next command has to be the next one of the story: the same operation, and for decisions the same kind of decision about the same claim. Texts, comments and the edits of the plan are free, but the story goes on as recorded, and the mock prints a warning. Other commands are answered from `more.http.jsonl` if the body is the same, and otherwise with `501 not_implemented` and a message that says what the story waits for. Bodies are not checked against the schema. `--tcp` does not exist.

**Import and files.** `POST /v1/library/import` first lists what would be sent. Any other `consent` than the hash of that list is refused with `consent_changed`; with the right one the file becomes a source of the project, and `getBlob` has its bytes: a real PDF of one page. The versions of `notes.md` and the output of the recorded command can be read, too. The originals of the two works in the story do not exist, so they answer `blob_missing`.

**The choice of models** works for any choice, not only for a recorded one: `settings.ts` computes previews, refuses what a server refuses, and applies. Its services, terms and prices are examples and not the catalogue of Keraia; `claude-agent` answers as signed in and `codex` as signed out. It reads and writes no file, asks nobody, and publishes no event after `applySettings`, because the ledger of the story is fixed. A server publishes `human.decided` and `config.recorded`. The story goes on with its own models, whatever was chosen.

**Trouble.** Type one of these words into its terminal, and Enter:

| Word | What happens | What it tests |
|---|---|---|
| `drop` | The next ledger frame is left out once | The gap rule. If nothing follows it, only the heartbeat shows it |
| `cut` | All streams end without `bye` | Resuming |
| `behind` | The next five ledger events come as history | No approvals until `caught_up` |
| `silence` | The open streams send nothing more | Three heartbeats, then reconnect |
| `lose` | The next command is carried out and never answered | `getCommand` says `recorded` |
| `fail`, then `restart` | The next command gets `outcome_unknown`, the server turns read-only | "may have been recorded"; afterwards it is |
| `forget`, then `restart` | The same | Afterwards it is not, and an approval waits for a new key press |
| `busy` | The next two commands get `overloaded` | Waiting with the same key |
| `restart` | `bye` with `restarting`, then another `instance` | Live text, jobs and `status` are void |
| `update` | The same with another `projection` | All projections are void |
| `restore` | The mock goes back to the beginning | `history_diverged` |
| `edit` | Somebody edits keraia.toml by hand | `content_changed` on the next preview or approval; `file.state` is `edited` |
| `stop` | `bye` with `stopping`, and it ends | No start without a key press |

**In place of the launcher.** Put a file called `keraia` into your `PATH`, with the path of your checkout:

```sh
#!/bin/sh
exec node /path/to/keraia/docs/api/examples/mock.ts "$@"
```

Then `keraia serve --detach`, `keraia serve --detach --restart` and `keraia stop` work in the folder of the project and print the lines of `README.md`, section 3.1. With `KERAIA_MOCK_ERROR=project_not_trusted` in the environment the launcher fails with that error until it is called with the option from the offer; `launcher.jsonl` has the lines for some of the codes, among them `ledger_not_accepted` and `ledger_torn`.

**In tests** the same mock can be used without a process of its own:

```ts
import { Mock } from "./mock.ts";

const mock = new Mock({ root: folder, speed: 40, smooth: true, heartbeatMs: 100 });
await mock.listen();
await mock.fault("drop");
await mock.close();
```

`tools/api-contract/src/replay.ts` does this. It has a small client that plays the person, once as recorded, once with missing frames, once with lost answers and restarts.

## Format

A line of `*.http.jsonl`:

```json
{"n": 9, "name": "input", "atMs": 6312, "request": {"method": "POST", "path": "…", "headers": {}, "body": {}}, "response": {"status": 202, "headers": {}, "body": {}}}
```

`n` counts through both files. `name` is for people. `atMs` is the time since the first request. Opening a stream has `connection` and no body. An answer without a body has none; one with raw bytes has `bodyBase64` instead. In `more.http.jsonl`, an answer that starts a job is followed by that job when it has ended. An answer with `changed: true` has a `cursor` after the end of the story, except for builds, exports, imports and checks, whose start the ledger does not note.

A line of `session.sse.jsonl` is a frame as the server published it, whoever was connected:

```json
{"n": 151, "after": 18, "atMs": 6315, "before": "cut", "frame": {"event": "job", "data": {}}}
```

`by` is the `n` of the command that wrote the event, and the frame belongs to its answer. `after` is the `n` of the last command before it: the work goes on by itself from there. Neither is there for the events before the session. `before` says what happened to the recorded client right before this frame: `cut`, `behind`, `caught_up`. A server adds `hello`, `caught_up`, `heartbeat` and the present state for each connection, and leaves out `affected` in what is history for it. To get the bytes of a frame:

```text
event: <frame.event>\n
id: <frame.id>\n            only if frame.id exists
data: <JSON of frame.data, without line breaks>\n
\n
```

A line of `session.state.jsonl` says how the answer to one query changes:

```json
{"from": 151, "path": "/v1/queue", "cursor": true, "etag": true, "set": {"total": 1}, "drop": ["nextPage"]}
```

After frame `from`, the fields in `set` have these values and those in `drop` are gone. For the conversation there is `put` instead, a list of entries that replace those with the same `seq`. The first line of a path has `cursor` if the answer has a `cursor`, which is always the present position, and `etag` if it has an `ETag`.

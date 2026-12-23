# Recorded session

**Synthetic.** Nothing here was recorded from a real server, model, registry or paper. A script simulated one session: works, authors, passages, model names, hashes and times are invented. The DOIs use the prefix `10.5555`, which is reserved for examples and resolves to nothing. Do not quote any sentence from these files as a finding.

What is real is the form. Every ledger event was written by the ledger of the kernel, which checks each one against `packages/schema` and chains the hashes. Every body and every frame is valid against [openapi.yaml](../openapi.yaml), with undocumented fields treated as errors.

It is simpler than a real session in two ways. A real claim has about a dozen rule checks, here it has a few. And a raw ledger line of a command has a field `command`, which the lines here leave out.

<!-- generated: fixture files -->
| File | One line is | Lines |
|---|---|---|
| `session.http.jsonl` | One request with its response, in order | 32 |
| `session.sse.jsonl` | One frame of the event stream | 243 |
| `more.http.jsonl` | One request with its response, for operations and errors the session does not touch | 46 |
| `events.sse.jsonl` | One `ledger` frame for each event type | 56 |
<!-- end of generated -->

## The story

A person asks how retrieval affects unsupported statements. The agent proposes a plan; the person narrows the years and confirms. The agent searches (one of two registries does not answer), reads two works, and writes a section of five claims. While it reads the second work, the stream breaks, and the client resumes. While the agent writes, this second connection falls behind for a moment (`behind`, then another `caught_up`).

The auditor rejects one paraphrase, and the inference built on it falls with it. The person sends the paraphrase back. The agent corrects it and writes the inference anew, and a second audit accepts the paraphrase. Meanwhile the person tries to sign the new inference with what was on the screen before that audit: a conflict, nothing recorded. After another look they sign.

The release gate finds two unreviewed claims in its random sample. The person reviews them, the gate passes, the person signs, and the bundle is written.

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
| 16 | `GET /v1/claims/…` | 200 |
| 17 | `GET /v1/fragments/…` | 200 |
| 18 | `POST /v1/human/decisions` | 200 |
| 19 | `GET /v1/claims/…` | 200 |
| 20 | `POST /v1/human/decisions` | 409 `decision_conflict` |
| 21 | `GET /v1/claims/…` | 200 |
| 22 | `POST /v1/human/decisions` | 200 |
| 23 | `POST /v1/releases` | 202 |
| 24 | `GET /v1/releases/…` | 200 |
| 25 | `GET /v1/queue` | 200 |
| 26 | `POST /v1/human/decisions` | 200 |
| 27 | `POST /v1/human/decisions` | 200 |
| 28 | `POST /v1/releases` | 202 |
| 29 | `GET /v1/releases/…` | 200 |
| 30 | `POST /v1/releases/…/sign` | 200 |
| 31 | `GET /v1/jobs/…` | 200 |
| 32 | `GET /v1/documents/retrieval-grounding` | 200 |
<!-- end of generated -->

## Format

A line of `*.http.jsonl`:

```json
{"n": 9, "name": "input", "atMs": 6312, "request": {"method": "POST", "path": "…", "headers": {}, "body": {}}, "response": {"status": 202, "headers": {}, "body": {}}}
```

`n` counts through both files. `name` is for people. `atMs` is the time since the first request. Opening a stream has `connection` and no body. An answer without a body has none.

A line of `session.sse.jsonl`:

```json
{"connection": 1, "afterExchange": 9, "atMs": 6315, "frame": {"event": "heartbeat", "data": {}}}
```

`afterExchange` is the last command, or the opening of the stream, that had been answered when the frame was sent. To get the bytes of a frame:

```text
event: <frame.event>\n
id: <frame.id>\n            only if frame.id exists
data: <JSON of frame.data, without line breaks>\n
\n
```

## A mock server

Listen on a Unix socket. Keep two things: which exchanges were served, and `position`, the `n` of the last command or stream served, 0 at the start. Call `next` the smallest `n` of an unserved command or stream in `session.http.jsonl`.

1. **Stream** (`GET /v1/events`). Serve the lowest connection that was not served yet, whatever `after` says, and set `position` to its `n`. Send its frames in order. Send a frame only when `afterExchange <= position`. Wait between frames as long as `atMs` says, but at most 300 ms. End the response after the last frame of the connection. If no connection is left, answer with `hello` and `caught_up` of the last one and keep it open.
2. **Command** (POST, PATCH). If the `Idempotency-Key` was used before, send the same answer again with `Idempotency-Replayed: true`. Otherwise take the first unserved exchange with the same method and path, send its response, and set `position` to its `n`.
3. **Query** (any other GET). Among the exchanges with the same path, query included, and `n < next`, take the first unserved one, or the last one if all were served.
4. **Not found in the session.** Look in `more.http.jsonl` by method and path. An example there with an error status is served only if you ask your mock for it, for example with an environment variable.
5. **Otherwise** `404 not_found`.

The mock answers what was recorded, whatever the client sent. Print a warning when a body differs from the recorded one, or when `X-Keraia-Seen` is missing: it shows where your client does something else than the story.

The first two answers of the session are a server that is still starting. To test the offline behaviour, stop the mock and start it again with the same state. To test gap detection, leave out one `ledger` frame. `tools/api-contract/src/replay.ts` in the repository of Keraia is such a mock, with a small client that plays the person.

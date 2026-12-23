# Server architecture

For the authors of the modules. What has to happen is in `docs/server/edge-cases.md`, what clients see in `docs/api`, and what the contract asks of the server alone in `docs/api/server.md`. This file says where things are and how to add yours. `src/ports/` has the exact interfaces; their comments are part of the contract between modules.

## Map

| Folder | Module | Phase | Also owns |
|---|---|---|---|
| `src/ports`, `contract`, `app.ts`, `main.ts`, `owners.ts`, `codes.ts`, `limits.ts`, `text.ts`, `fault.ts`, `seams.ts`, `outside/index.ts`, `test/support`, `scripts` | SKELETON | 0 | `packages/host/src/{ports,refusal,index}.ts`, the rules in `tools/architecture.test.ts` |
| `src/start` | START | 1 | `packages/cli/src/serve`, `packages/kernel/src/core/lock.ts` |
| `src/life`, `src/run.ts` | LIFE | 1 | |
| `src/writer` | WRITER | 1 | `ledger.ts`, `ledger-file.ts`, `blobs.ts` and `chain.ts` of `packages/kernel/src/core` |
| `src/commands` | CMD | 1 | the operation `getCommand` |
| `src/http` | HTTP | 1 | the operation `getBlob`, in `raw.ts` |
| `src/read` | READ | 2 | |
| `src/stream` | STREAM | 2 | |
| `src/client` | CLIENT | 2 | |
| `src/sessions` | RUN | 3 | `packages/host/src/loop` |
| | MODEL | 3 | `packages/host/src/calls`, `models` in `src/outside` |
| | agents that ask each other, `docs/agents/design.md` | 3 | `packages/host/src/agents`: the tool `ask_colleague`, the prompt of a colleague, what crosses from one model to the other |
| `src/workspace` | WORK | 3 | `packages/host/src/tools/work`, `shell` in `src/outside` |
| `src/sources` | SRC | 3 | `packages/host/src/tools/sources`, `net` and `extractor` in `src/outside` |
| `src/review` | REVIEW | 4 | `packages/host/src/queue` |
| `src/audit` | AUDIT | 4 | `packages/host/src/verify`, `checker` in `src/outside` |
| `src/jobs` | JOB | 4 | |
| `src/build` | BUILD | 4 | |
| `src/release` | RELEASE | 4 | `packages/host/src/release` |
| `src/bundle` | BUNDLE | 4 | `packages/audit/src/bundle` |
| `src/settings` | SETTINGS | 4 | `packages/providers/src/cli/status.ts`, `outside/models.ts` for `admit` |

A folder holds the simplest implementation that keeps its port, or an `index.ts` that contributes nothing. Replace the inside as you like. app.ts already calls the `create…` function of every folder, so nobody but SKELETON edits it.

A module imports its own files, `ports`, `contract`, `codes`, `fault`, `limits`, `seams` and `text`, and packages below the server. `packages/host` cannot import the server; its ports are in `packages/host/src/ports.ts` and `src/ports` exports them again. The architecture test enforces this, and that only WRITER opens a ledger, only CMD commits, only HTTP and the CLI make a `HumanContext`, and nobody uses the real clock or a timer.

## The path of a command

```
http      admission → route → parameters → body                 http/index.ts
commands  key → X-Keraia-Seen → shape of the body → read_only    commands/index.ts
handler   prepare (may await: blobs, files)                      your folder
writer    decide (synchronous) → append → sync → listeners       writer/writer.ts
handler   committed → answer
http      status, headers, JSON
```

- `decide` sees the state at the head and collects events. Nothing is written before it returns, and nothing if it throws. So check every precondition there, not in `prepare`.
- To say no, `throw refuse("code", details)`, in `prepare`, in `decide` and in queries alike. Any other exception is a fault: 500 `internal` and an entry in the log.
- Commands of one session, and `recordDecisions`, are decided in the order in which they arrived (`commands/order.ts`). A slow `prepare` holds up nobody else, but it does hold up the later commands of its session.
- `answer` builds the body from the recorded events and the state. The same function serves the first answer and a repetition after a restart, so nothing in it may come from memory.
- A command that appends nothing returns `{ changed, body }` from `decide`.
- Work of the server itself goes through `journal.record`. It has the same rules and cannot name a person.
- A command may record only the event types that `x-keraia-events` lists for it.
- An event that contradicts an earlier one, such as a check of a claim nobody made, is refused as a fault before it is written. The table is `writer/contradictions.ts`: a new event type with such a tie gets a line there.

## The path of an event

The writer calls the `onDurable` listeners after the sync and before the answer. STREAM is only woken by that: it reads on from the last event it has published, in the next turn of the event loop, encodes one frame for all and wakes the connections. Each connection keeps only its position: live ones read the shared buffer, others read the ledger through `History.after`. Projections are folded by the kernel when somebody asks `state.of(projection)`.

`src/stream/event-views.ts` has one entry per event type, and a type without one does not compile. `"private"` reaches clients under its own type with empty `data` and `withheld: true`. An event whose view fails, or is larger than a frame, is sent as type `withheld.event`: the contract demands all fields of a view for a type that it knows, and none for one that it does not. `src/stream/labels.ts` has one entry per type as well: what the event can change about the labels of claims.

## Start and stop

app.ts runs the steps of catalogue 6.1; `start.*` steps mark them. `acquire` only takes the lock. `Held.load` checks the ledger afterwards in slices of a few milliseconds, while the socket already answers `getHealth`. A module that has to close something after a crash returns a `Recovery`. A module that has something to end registers `life.onLeaving(stage, …)`. Stages end one after the other: jobs, sessions, processes, commands, streams, listener, writer. In `read_only` only the first three run. After its hook a module begins nothing new.

`life.onWatch(look)` calls a module every few seconds, for what others can change behind our back: the folder, the socket, free space. Under load ask `life.yields("live" | "jobs" | "requests")`; whatever is not on that list never gives way. Work longer than some milliseconds awaits `clock.turn()` between its slices.

An exception that nobody catches ends the process at once, so give every promise an owner.

## Settings that change

`site.config` and `site.named` are replaced while the server runs, and only by SETTINGS, through `Core.changeover` (architecture test). Read them when you need them and keep no copy, unless your work must keep what it began with: a session does, and reads its own from its first events. Whoever prepares something from the settings gives `holds`: CMD asks it right before `decide`, and prepares again if the settings are others by then. `Module.admit` is asked before each request to a model and refuses by throwing. It is for what may have changed since a person agreed, such as a local server that has begun to pass its model on.

## Changing a port

1. Only the owner of SKELETON edits `ports`, `codes.ts`, `limits.ts`, `owners.ts` and `app.ts`. Everybody else asks for the change and says which case needs it.
2. A new optional field or a new method is compatible. For anything else the owner changes all callers in the same step.
3. A code or a published limit changes in `docs/api` first. Then `bun run generate` in this package.
4. A number that only your module needs stays in your module.

`HostPorts.calls` is the one `ModelCalls` of the server: MODEL replaces `createCalls` in app.ts. A module contributes tools of the generator as `Module.tools`; RUN reads them through `Core.tools()`, chooses by the settings and the sandbox (`ShellPort.sandbox`), and records them with the session. A tool that refuses throws `ToolDenied`, one that fails `ToolFailed`; the model reads their `content` and never the message of another error. `Module.prompts` are the texts with which a module asks its roles: a session has one per role, and goes on only as long as they stay the same (RUN-28). `journal.follow` tells a module what others have recorded, so nobody has to call another module to wake it.

Work that outlives its request is a job. `decide` calls `jobs.admit` first and then records the start if the job costs money; `committed` calls `jobs.start` with the ID of that event, and `answer` shows `jobs.view(id, state)`, which also knows an audit or a gate of an earlier process. If nothing is recorded, `decide` calls `jobs.start` itself. The job looks at its signal before it does anything, because one that was cancelled before its turn may be run just to record its end.

## Adding a route

The operation has to be in `docs/api/openapi.yaml` and in `owners.ts` under your folder. Then your `create…` function returns it. One example of each kind of route:

```ts
export const createExample: CreateModule = ({ jobs }) => ({
  routes: {
    startBuild: { command: startBuild(jobs) },                       // CommandHandler<"startBuild">
    getProject: { read: (state, { params }) => ({ … }) },            // projection: READ adds the cursor
    listJobs:   { answer: () => ({ items: [] }) },                   // about the server, without a cursor
    getBlob:    { respond: async ({ params, headers }) => new Response(…) },
  },
});
```

The compiler knows the parameters, the body and the answer of each operation. HTTP has checked parameters and CMD the body, and defaults are filled in. The operation appears in `getCapabilities` by itself. Text from outside becomes a `DisplayText` only through `displayText()`.

## Testing a case

One file per case or group, in `test/<module>/`. The title begins with the ID; that is how `bun run cases` finds it. Tests of `packages/host` and `packages/cli` count as well. `test.skip` and `test.todo` do not.

```ts
test("CMD-03 a repeated key waits for the first request", async () => {
  const { client, seams } = await startTestServer({ limits: { repeatWaitMs: 5_000 } });
  const held = seams.steps.hold("command.validated");
  const first = client.call("changeGlossary", { key, body: { add: ["GPT-4"] } });
  await held.reached;
  …
});
```

| Tool in `test/support` | For |
|---|---|
| `startTestServer({ root, limits, parts, seams })` | The server in this process, on a real socket and real files. `parts` replaces modules |
| `startProcess(root, { step, after, from }, wrap)` | The server as a process. Without a step it is the shipped `main.ts`; with one it kills itself there; `sync` and `synced` are the moments before and after each sync, of whatever file. `wrap` changes the command line, for a preloaded file or a limit of the shell |
| `seams.steps` | `hold`, `fail` or `at` a named step; `passed` lists them |
| `seams.clock` | `advance` (time passes), `jump` (somebody sets the clock), `stall` (the process is blocked or the machine sleeps: timers come late) |
| `seams.sync`, `seams.log` | Fail the next sync; read the log |
| `client.call`, `client.stream`, `client.send` | Every answer and frame is checked against the contract; `send` for requests a good client would not make |
| `RawClient` | Literal bytes, half-close, a client that stops reading |
| `scriptedModels` | Models that answer from a script and can be held |
| `ledgerOf(root)` | The ledger as it is on the disk |
| `knowLedger(root)` | Tells the record of this machine that the ledger is ours as it is now. The two starters above do so before the first start of a folder and never again: from then on only servers write the ledger, and a start that asks a person after a crash has found a mistake. A test that cuts or continues the ledger between two starts says so itself (START-19). The record lies in a temporary `XDG_STATE_HOME` of the test process |

Steps of a command: `command.validated`, `blob.written`, `commit.enter`, `append.before`, `append.partial`, `sync.before`, `sync.after`, `publish.before`, `publish.after`, `respond.before`. Of a start: `start.harden`, `.inspect`, `.lock`, `.room`, `.load`, `.recover`, `.ready`, `load.slice` after each slice of the check, and `recovery.<name>`. Of a lock: `lock.judged_stale`, `lock.claimed`, `lock.acquired`; these cannot be held. Of a stop: `stop.<stage>`. Of a job: `job.started`, after it has got its slot and before its first step. Add your own with `steps.reach("what.when")`, or `steps.pass` in code that must not wait; only the first kind can be held.

A module brings its larger tools itself: FakeDisk and crash states (WRITER), generated ledgers and hostile projects (START), the oracle for labels (READ), the fold of a stream (STREAM), the mock server (CLIENT), the corpus of raw requests and a real browser (HTTP).

## Build order

| Phase | Modules | Done when |
|---|---|---|
| 1 | START, LIFE, WRITER, CMD, HTTP | `bun run cases START LIFE WRITER CMD HTTP --require critical` passes |
| 2 | READ, STREAM, CLIENT | the terminal client follows a scripted ledger |
| 3 | MODEL, WORK, SRC, RUN | a faux run reaches `submit` and survives a kill at every append |
| 4 | REVIEW, AUDIT, JOB, BUILD, RELEASE, BUNDLE | a faux run reaches a signed bundle that both verifiers accept |

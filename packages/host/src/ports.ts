// SPDX-License-Identifier: AGPL-3.0-only

// What the modules of this package get from whoever runs them. The server wires these ports in packages/server/src/app.ts;
// a test, or a run without a server, may wire others. They stand here and not in the server because the server imports
// this package and never the other way round.
//
// Owned by whoever owns packages/server/src/ports (see ARCHITECTURE.md there). Nobody else edits this file.

import type { BlobAddress, BlobStore, CommandId, HandleIssuer, Ledger, Projection, Runtime, TextExtractor } from "@keraia/kernel/core";
import type { Net } from "@keraia/kernel/net";
import type { Collected, ModelRequest, Provider, ToolSpec } from "@keraia/providers";
import type { BlobLabel, BlobRef, DocumentId, ExecRun, ExtractionFailure, LedgerEvent, LedgerPosition, NewEvent, Role, RoleBinding, Sha256, Slug, SourceId, Ulid, WorkManifest } from "@keraia/schema";

// ---- time, chance, seams

export interface Clock {
  /** Wall clock, milliseconds since the epoch. Jumps. For display and records, never for durations. */
  now(): number;
  /** Never goes back. For durations and deadlines. */
  monotonic(): number;
  /**
   * Runs `task` once after at least `ms`. Returns a function that cancels it and may be called at any time. There is
   * no interval: re-arm it in the task, so that a machine that slept gets one tick and not a burst. An exception in
   * `task` is a programming error and ends the process.
   */
  after(ms: number, task: () => void): () => void;
  /**
   * Resolves after sockets, signals and due timers have had their turn. Await it between two slices of long work: an
   * `await` on anything that is already there lets nothing else run (LIFE-12).
   */
  turn(): Promise<void>;
}

export type RandomBytes = Runtime["random"];

/**
 * Named points where a test may hold, fail or kill the process; in production they do nothing. Names are `what.when`,
 * for example `sync.before`. A new point needs no declaration: a test that waits for one nobody passes fails and
 * lists those that were passed.
 */
export interface Steps {
  /** For code that must not yield. A test can throw here or stop the whole process, but not hold one caller. */
  pass(step: string): void;
  /** For code that awaits anyway. A test can hold the caller. */
  reach(step: string): Promise<void>;
}

/** Codes, IDs and numbers. Never a message of a foreign error, a text, a path or a value of the configuration. */
export interface Log {
  write(level: "info" | "warn" | "error", code: string, facts?: Readonly<Record<string, string | number | boolean>>): void;
}

// ---- the ledger

/**
 * The ledger folded up to one position. Valid only until the callback that received it returns: the objects behind
 * `of` change in place with the next commit, so copy what has to survive an `await`.
 */
export interface State {
  /** The last event this state contains. */
  readonly head: LedgerPosition;
  /**
   * State of a projection. A projection is a constant of the module that needs it; there is no common list to extend.
   * It must depend on nothing but the events, because it is thrown away and folded again at any time.
   */
  of<S extends object>(projection: Projection<S>): Readonly<S>;
}

/** What the commands of the document kernel take, for example `writeSection(tx.kernel, …)`. */
export interface KernelScope {
  readonly ledger: Ledger;
  readonly blobs: BlobStore;
  readonly handles: HandleIssuer;
  readonly runtime: Runtime;
}

/** One command being decided. Valid only inside `decide`; every use afterwards throws. */
export interface Transaction extends State {
  /**
   * Adds events to the command. They are written together after `decide` has returned: all of them, or none if it
   * throws. `of` and `head` do not show them. IDs, times, positions and hashes are given at the write.
   */
  append(...events: readonly NewEvent[]): void;
  /**
   * The same transaction for commands of the document kernel that append by themselves. Their events join the command
   * at the place of the call. A kernel command that appends and then reads the ledger again throws here, because its
   * first events would not be there: it has to be split into two commands.
   */
  readonly kernel: KernelScope;
}

export interface Recorded<T> {
  /** What `decide` returned. */
  readonly value: T;
  /** The events as written, in order; empty if `decide` appended none. */
  readonly events: readonly LedgerEvent[];
  /** The last event of the ledger after the command. */
  readonly head: LedgerPosition;
}

/** The ledger for work the server does by itself: calls, tools, checks, jobs. A command of a person never comes this way. */
export interface Journal {
  /** One position, no `await`. For reading what the next step needs. */
  read<T>(build: (state: State) => T): T;
  /**
   * Runs `decide` once at the head of the ledger, writes and syncs its events as one command, publishes them, then
   * resolves. Every precondition belongs into `decide`: whatever was read before an `await` may be outdated.
   *
   * - `decide` is synchronous. It may be called later than `record`, but never while another command is being decided.
   * - If it throws, nothing is written and the promise rejects with that error.
   * - An event with a human actor, or one that says a person did something, is refused as a programming error.
   * - Rejects with `Refusal("read_only")` when nothing can be written any more, and with `Refusal("outcome_unknown")`
   *   when this very write failed. Both mean: stop working; the next start decides from the file.
   *
   * `command` is the command of a client that this work carries out, for a job that records its key late. Without it a
   * key is made, so that several events are always whole or absent after a crash.
   */
  record<T>(decide: (tx: Transaction) => T, command?: CommandId): Promise<Recorded<T>>;
  /**
   * Tells `listener` of everything that is recorded from now on, by whomever: the events of one command at a time, in
   * order, soon after they were published. This is how a module learns that another one has left it work, such as a
   * claim to check or an answer to go on with. What was recorded before the start is in `read`. The listener may call
   * `record`; an exception in it is a programming error and ends the process.
   */
  follow(listener: (events: readonly LedgerEvent[]) => void): void;
}

export interface Blobs {
  /**
   * Stores bytes durably, folders included, before the promise resolves. An event may name the result only after that.
   * Orphans of commands that failed are harmless and stay. Rejects with `Refusal("read_only")` when nothing can be written.
   */
  store(content: Uint8Array | string, label: BlobLabel): Promise<BlobRef>;
  /** The content without its salt. The hash was checked: a missing or damaged blob rejects with a `BlobError`, never gives other bytes. */
  read(blob: BlobAddress): Promise<Uint8Array>;
}

/**
 * What a module has to close after a crash. Runs in step 7 of the start, before anybody is served, in the order of
 * `order`. It derives what is missing from the ledger alone and appends only that, so a start that is killed and
 * repeated ends in the same state. Only the kernel acts here, and only with the event types of CMD-09.
 */
export interface Recovery {
  readonly name: string;
  readonly order: number;
  closing(tx: Transaction): void;
  /** Work outside the ledger, for example ending processes. Runs before `closing` of the same module. `state` is valid up to its first `await`. */
  before?(state: State): Promise<void>;
}

// ---- stopping

/** In this order. All hooks of a stage run at the same time, and the next stage begins when all have ended. */
export const STAGES = ["jobs", "sessions", "processes", "commands", "streams", "listener", "writer"] as const;
export type Stage = (typeof STAGES)[number];
/** The stages that also run when the server stays up but cannot record any more. */
export const WORK_STAGES: readonly Stage[] = ["jobs", "sessions", "processes"];

export type ReadOnlyReason = "write_failed" | "storage_full" | "ledger_corrupt" | "ledger_replaced" | "lock_lost" | "project_moved" | "project_gone";
export type Leaving = "stopping" | "restarting" | ReadOnlyReason;

export interface Lifecycle {
  /**
   * Says how a module ends its work. The hook is called at most once per process. While stopping it may still record
   * how things ended; for a `ReadOnlyReason` it must not try. It has to give up by itself: a hook that never ends is
   * cut off by the deadline of LIFE, and the next start treats that as a crash. From the call on the module begins
   * nothing new: a command accepted before the stop is still recorded, and the next start does the work it asks for.
   */
  onLeaving(stage: Stage, end: (why: Leaving) => Promise<void> | void): void;
  /** Reports a provider or registry that is not simply available, or `null` when it is again. Shown to clients. */
  upstream(kind: "provider" | "registry" | "web_search", name: string, state: { state: "throttled" | "unreachable" | "offline"; until?: string } | null): void;
}

// ---- live frames

export interface SessionActivity {
  session: Ulid;
  state: "running" | "idle" | "paused" | "ended";
  pausedFor?: Extract<LedgerEvent, { type: "session.paused" }>["data"]["reason"];
  /** Present while `running`. */
  turn?: Ulid;
  waiting?: Waiting;
  steps: { used: number; limit: number };
  /** Messages no call to the model has contained yet. */
  unreadInputs: number;
  pendingChecks: number;
}

export interface Waiting {
  on: "provider" | "registry" | "slot" | "checks" | "job" | "colleague";
  name?: string;
  job?: Ulid;
  /** ISO time. */
  until?: string;
  attempt?: number;
}

export interface Progress {
  session: Ulid;
  call?: Ulid;
  invocation?: Ulid;
  phase: "thinking" | "searching" | "fetching" | "extracting" | "reading" | "checking" | "running";
  done?: number;
  total?: number;
}

/**
 * Things worth seeing and not worth recording. Never blocks, never throws, promises nothing: a frame may reach some
 * clients, all or none. A frame comes after every event that was committed before the call.
 */
export interface Live {
  /** Text of the generator as it arrives, uncleaned. Offsets, cleaning and joining are done behind this port. */
  text(part: { session: Ulid; call: Ulid; attempt: number; text: string }): void;
  progress(progress: Progress): void;
  /** The whole short state, each time it changes. The last one is kept for clients that come later, until `ended`. */
  session(activity: SessionActivity): void;
}

// ---- jobs

export type JobKind = "audit" | "build" | "release_gate" | "release_finish" | "export" | "verify_bundle" | "check_bibliography" | "library_import";

export interface JobRequest<T = unknown> {
  kind: JobKind;
  /** Equal for two requests that mean the same work, for example `<document>:<hash of the parameters>`. */
  equal: string;
  document?: Slug;
  /**
   * For work that costs money: the ID of the event that recorded its acceptance (`audit.started`, `release.started`).
   * That event must be durable before `start` is called. Without it the job gets an ID of its own and is forgotten
   * when the process ends. Such a job is always run: if it is cancelled before its turn, or the server stops, `run` gets a
   * signal that has fired already, so that it can record its end.
   */
  id?: Ulid;
  /**
   * What it resolves with is `result` of the job, so an object of the contract's `JobResult`. A rejection makes the job
   * `failed`, or `cancelled` if somebody had asked for that; the code of a `Refusal` is shown, any other error is
   * `internal`. Never called inside the command that starts the job.
   */
  run(job: JobContext): Promise<T>;
}

export interface JobContext {
  readonly job: Ulid;
  /** Fires when somebody cancels the job and when the server leaves `ready`. What is recorded stays. */
  readonly signal: AbortSignal;
  progress(phase: string, done: number, total?: number): void;
  /** Shown until it is called with `null`. */
  waiting(on: Waiting | null): void;
}

export interface Jobs {
  /**
   * Whether such a job may start: the ID of an equal one that is running or queued, or `undefined` for "yes". Throws
   * `Refusal("too_many_jobs")`, and for builds, exports and imports `Refusal("job_conflict")` if another one of the same
   * document is in the way. Called in `decide`, before the event of the acceptance.
   */
  admit(kind: JobKind, equal: string, document?: Slug): Ulid | undefined;
  /**
   * Runs the job when a slot is free and the server is `ready`. Call it in the same synchronous step as `admit`, or in
   * `committed` of that command. It never refuses, so work that goes on after a restart needs no `admit`.
   */
  start(request: JobRequest): Ulid;
  /**
   * A part of a running job, on its slot, and a job of its own for whoever looks or cancels. Ends as the part ends: it
   * rejects if somebody has cancelled that. If an equal job is there already, `request.run` is not called: one that runs
   * is waited for, and one that is queued is taken over, so a running job never waits for a queued one. If the parent is
   * cancelled, its part is as well, and a job that others have started goes on without it.
   */
  inside<T>(parent: JobContext, request: JobRequest<T>): Promise<T>;
  /** `asked`: the signal fires as soon as the present step is over, and the end comes later. `refused`: this kind cannot be cancelled. */
  cancel(job: Ulid): "asked" | "finished" | "refused" | "unknown";
}

// ---- the world outside

/** Opens models by their name under `[models]`. In tests a script answers. */
export interface Models {
  /** Throws `Refusal("not_configured")` when the model or its key is missing. The provider records nothing: MODEL does. */
  open(name: string): Provider;
  /**
   * Whose limit a model uses up. Models with the same address and key have the same account. A word that clients may see,
   * without address or key. Without this method every model counts as an account of its own.
   */
  account?(name: string): string;
}

export interface FileChange { path: string; before: Sha256 | null; after: Sha256 | null }

/**
 * `Shell` of packages/workers. One command at a time. Record `exec.started` between `prepare` and `start`. Both reject with
 * an error whose `code` says why: `sandbox_unavailable`, `path_forbidden`, `disk_low`, `manifest_failed`, `sandbox_failed`.
 */
export interface ShellPort {
  prepare(command: { run: Ulid; command: string; dir?: string; timeoutMs: number; abort?: AbortSignal }): Promise<PreparedRun>;
  /** Kills what a command of an earlier process left running. */
  endLeftovers(run: Ulid): Promise<number>;
  /** What every command runs in, for `session.started`. Without this method, or with `active: false`, the generator gets no shell. */
  sandbox?(): Promise<Extract<LedgerEvent, { type: "session.started" }>["data"]["sandbox"]>;
  /** Every regular file of `work/` with its hash. Rejects if that cannot be said for all of them. Needs no sandbox. */
  files?(): Promise<WorkManifest>;
}
export interface PreparedRun {
  facts: Pick<ExecRun, "dir" | "sandbox" | "env" | "timeoutMs" | "memoryLimited">;
  before: WorkManifest;
  start(): Promise<FinishedRun>;
  /** Makes room for another command if this one will not run. */
  cancel?(): void;
}
export interface FinishedRun {
  /** Absent if the files could not be listed. `unlisted` says why, and `changes` is empty. */
  after?: WorkManifest;
  unlisted?: string;
  changes: FileChange[];
  exit?: number;
  signal?: string;
  stopped?: "timeout" | "aborted" | "disk_low" | "memory";
  timedOut: boolean;
  durationMs: number;
  stdout: Uint8Array;
  stderr: Uint8Array;
  truncated: boolean;
  dropped: number;
  leftovers: number;
}

/** `LocalChecker` of packages/workers. */
export interface CheckerPort {
  identity(): Promise<{ ok: true; binding: RoleBinding } | { ok: false; detail: string }>;
  score(items: readonly { id: string; claim: string; document: string }[], deadlineMs: number): Promise<{ ok: true; scores: string[] } | { ok: false; reason: ExtractionFailure; detail: string }>;
}

// ---- between the modules of this package. Used from phase 3 on, and open to change until it begins.

export interface ModelCall {
  role: Role;
  /** Name under `[models]`. */
  model: string;
  request: ModelRequest;
  /** Only for the generator: calls of other roles belong to no session, or its history would show the auditor. */
  session?: Ulid;
  doc?: DocumentId;
  epoch?: number;
  /** Hashes of the `input.received` events that this request is the first to contain. */
  inputs?: readonly Sha256[];
  /**
   * Every source of which the request holds text, also in passages of earlier turns; the answer may repeat it. An export
   * decides by this list what may be passed on, so a missing entry leaks text (EVENTS.md, general rule 7).
   */
  sources: readonly SourceId[];
  signal: AbortSignal;
  /** Why the call stands still: a pause the provider asked for, or no free slot. `null` when it goes on. */
  waiting?(on: Waiting | null): void;
  /**
   * Runs in the command that records an attempt, before anything is sent, for every attempt. For what may have changed
   * since the request was built: what it throws rejects the call, and nothing is recorded or sent.
   */
  begin?(tx: Transaction): void;
  /**
   * What follows from the end of the call, for example the visible text, the calls it asks for, a verdict or a pause.
   * Called once, however the call ends. The slow half stores blobs; the function it returns runs in the command that
   * records the last `model.responded`, so that both are in the ledger or neither is. If nothing was sent, or the end of
   * the last attempt is recorded already, that is a command of its own.
   */
  settle?(ended: ModelCallEnd): Promise<(tx: Transaction) => void>;
}

export interface ModelCallEnd {
  call: Ulid;
  /**
   * `ok` with the stop `refusal` or `length` is a recorded answer, too, but none of its tool calls is in `toolCalls`:
   * they are in `discarded`. A signal that fires after the last byte changes nothing, so ask it before you act on this.
   * `error.kind` is `aborted` if the signal had fired or the server is leaving. `attempt` is the last one that was sent,
   * or 0: a call can end while it waits, because it was cancelled or because the provider asks for a pause that is too long.
   */
  outcome: Collected;
}

/** MODEL, for RUN, SRC and AUDIT. There is one for the whole server, because all roles share the limit of a provider. */
export interface ModelCalls {
  /**
   * One call with all its attempts. Each attempt has one `model.requested` before anything is sent and one
   * `model.responded` before the promise resolves. A failure of the provider is a result and never a rejection. It rejects
   * with a `Refusal` (`not_configured`, or those of `Journal.record`), with what `begin` or `settle` threw, or because of
   * a fault of our own; whatever was sent is closed in the ledger before, if that can still be written.
   */
  call(call: ModelCall): Promise<ModelCallEnd>;
}

/** A tool of the generator. WORK, SRC and RUN each contribute theirs; RUN holds the list and the gate in front of it. */
export interface Tool {
  readonly spec: ToolSpec;
  /**
   * The slow half: network, files, processes, model calls. Everything it reads from the ledger may be outdated when
   * `Finish` runs. The gate has checked `arguments` against `spec.parameters`, which has to be a TypeBox schema with
   * closed objects. A `ToolDenied` or `ToolFailed` ends the call with its reason; any other rejection becomes
   * `tool.failed` with `exception`, or with `aborted` if `signal` had fired. The model never sees the message of a
   * foreign error. What the call leaves behind belongs into `Finish`, as far as that is possible.
   */
  run(call: { invocation: Ulid; session: Ulid; arguments: unknown; signal: AbortSignal }): Promise<Finish>;
}
/**
 * The other half runs in the commit that also records `tool.completed`, so the effect and its end are one command.
 * `content` is what the model reads, `output` the machine-readable result. `sources` are those whose text is in
 * `content`: an export decides by them, so a missing one leaks text.
 */
export type Finish = (tx: Transaction) => { content: string; output: unknown; sources?: readonly SourceId[] };

type ReasonOf<T extends "tool.denied" | "tool.failed"> = Extract<LedgerEvent, { type: T }>["data"]["reason"];

/** Thrown by a tool, in `run` or in `Finish`: the call is refused and had no effect at all. `content` tells the model why, and what it may do instead. */
export class ToolDenied extends Error {
  override readonly name = "ToolDenied";
  readonly reason: ReasonOf<"tool.denied">;
  readonly content: string;

  constructor(reason: ReasonOf<"tool.denied">, content: string) {
    super(reason);
    this.reason = reason;
    this.content = content;
  }
}

/** Thrown by a tool, in `run` or in `Finish`: the call had begun and did not reach its end. What it has recorded stays. */
export class ToolFailed extends Error {
  override readonly name = "ToolFailed";
  readonly reason: ReasonOf<"tool.failed">;
  readonly content: string;

  constructor(reason: ReasonOf<"tool.failed">, content: string) {
    super(reason);
    this.reason = reason;
    this.content = content;
  }
}

/** Everything the modules of this package may ask for. Each names the part it needs, for example `Pick<HostPorts, "journal" | "clock">`. */
export interface HostPorts {
  readonly clock: Clock;
  readonly random: RandomBytes;
  readonly steps: Steps;
  readonly log: Log;
  readonly journal: Journal;
  readonly blobs: Blobs;
  readonly live: Live;
  readonly life: Lifecycle;
  readonly jobs: Jobs;
  readonly models: Models;
  readonly calls: ModelCalls;
  readonly net: Net;
  readonly extractor: TextExtractor;
  readonly shell: ShellPort;
  readonly checker: CheckerPort;
}

// SPDX-License-Identifier: AGPL-3.0-only

// The client: finds the server of a project, has it started if there is none, follows its stream over every interruption,
// and sends commands. The behaviour is that of docs/api/README.md 6.2 and tui-guide.md 3.

import { realpathSync } from "node:fs";
import { API_VERSION, type Capabilities, type CommandOperation, type Cursor, type Health, type Job, type LedgerEvent, type Ok, type Params, type Project, type QueryOperation, type ServerStatus, type Ulid } from "../contract/index.ts";
import { LIMITS, type Limits } from "../limits.ts";
import type { Clock } from "../ports/index.ts";
import type { ViewOperation } from "./after.ts";
import { Copies, type KnownLabel, type View } from "./copies.ts";
import { Fold, type LiveWords } from "./fold.ts";
import { FrameParser } from "./frames.ts";
import { publishedServer } from "./health.ts";
import { ClientError, type Problem } from "./problem.ts";
import { type Question, Questions } from "./questions.ts";
import { type CommandInput, type OpenCommand, type Outcome, Sending, WAITS, patience } from "./sending.ts";
import { type Reply, type Request, Wire, problemOf, refusalOf, requestOf, whyNot } from "./wire.ts";

/** How often a server that checks its ledger is asked how far it is. */
const LOOK_MS = 250;
/** In a row, before the launcher is asked whether there is a server at all. */
const REFUSED = 3;
/** The same fault at the same place this many times is no accident (events.md 4). */
const FAULTS = 3;
/** A timer that comes later than this says that this process stood still, and nothing about the server. */
const OVERDUE_MS = 1_000;

/** The one line of `keraia serve --detach` (README 3.1). */
export type LauncherLine = { readonly ok: true; readonly instance: string } | { readonly ok: false; readonly error: Problem };
export type Launch = () => Promise<LauncherLine>;

/**
 * - `launching`: the launcher works; `checking`: the server checks its ledger, see `progress`;
 * - `loading`: connected, history is on its way; `live`; `behind`: it was live and reads history again;
 * - `offline`: there was a connection and will be one, nobody has to do anything; `interruption` says why;
 * - `failed`: nothing happens until a person has read `problem` and `start` is called again.
 */
export type Phase = "idle" | "launching" | "checking" | "loading" | "live" | "behind" | "offline" | "failed" | "closed";

export interface ClientOptions {
  /** The project folder. A server of another one is never used. */
  readonly root: string;
  /** `<name>/<version>`, for the header X-Keraia-Client. */
  readonly name: string;
  /** Runs the launcher. Without it this client waits for a server and starts none. */
  readonly launch?: Launch;
  /** Goes on behind this event, or from the beginning. By default from the present position of the project. */
  readonly after?: Cursor | "start";
  /** Each event once and in order. `isNow` is false for history, on which nobody may act. The cursor moves after it has returned. */
  readonly onEvent?: (event: LedgerEvent, isNow: boolean) => void;
  /** A person has to say something. Never for something that is answered already. */
  readonly onQuestion?: (question: Question) => void;
  readonly onQuestionClosed?: (question: Question) => void;
  /** The ledger was restored or replaced. Everything this client had is gone, and the person has to know. */
  readonly onReplaced?: () => void;
  /** Something that can be seen has changed. Comes once for each portion of bytes. */
  readonly onChange?: () => void;
  readonly clock?: Clock;
  readonly random?: () => number;
  readonly limits?: Partial<ClientLimits>;
}
export type ClientLimits = Pick<Limits, "helloMs" | "silentHeartbeats" | "reconnectMs" | "reconnectMaxMs" | "restartMs" | "answerMs" | "attempts" | "startStallMs">;

/** Why a connection ended or did not begin. */
type End =
  | { readonly why: "refused" | "silent" | "ended" | "fault" | "leaving" | "stopping" | "restarting" | "other_history" }
  | { readonly why: "busy"; readonly waitMs: number }
  | { readonly why: "failed"; readonly problem: Problem };

/** What may be sent while the screen may show something wrong, and while nothing can be recorded (tui-guide.md 3.1). */
const WHILE_BEHIND: ReadonlySet<CommandOperation> = new Set<CommandOperation>(["sendInput", "abortTurn", "cancelJob"]);
const WHILE_READ_ONLY: ReadonlySet<CommandOperation> = new Set<CommandOperation>(["abortTurn", "cancelJob"]);
const FINAL: ReadonlySet<string> = new Set<Job["state"]>(["succeeded", "failed", "cancelled", "interrupted"]);

const STOPPED: Problem = { code: "stopped", message: "The server was stopped." };
const NOT_BACK: Problem = { code: "restart_timeout", message: "The server said that it would restart, but it does not answer." };
const BROKEN: Problem = { code: "gap", message: "The server leaves out an event or sends something unreadable, again and again. `keraia-kernel verify` checks the ledger." };
const CHANGING: Problem = { code: "history_diverged", message: "The ledger is another one each time." };
const WRONG_PROJECT: Problem = { code: "wrong_project", message: "The server that answers belongs to another folder." };
const WRONG_VERSION: Problem = { code: "incompatible", message: "The server speaks another version of the API. Restart it, or update Keraia." };
const CLOSED: Problem = { code: "closed", message: "This client was closed." };
const NOT_NOW: Problem = { code: "not_connected", message: "There is no connection to the server now." };
const CATCHING_UP: Problem = { code: "catching_up", message: "What is shown may be out of date. Try again in a moment." };
const READ_ONLY: Problem = { code: "read_only", message: "The server cannot record anything until it is restarted." };
const MISSING: Problem = { code: "not_implemented", message: "This server does not have the operation." };

const NOBODY: Reply = { kind: "none", why: "refused" };

export const systemClock: Clock = {
  now: () => Date.now(),
  monotonic: () => performance.now(),
  after(ms, task) {
    const timer = setTimeout(task, ms);
    return () => clearTimeout(timer);
  },
  turn: () => new Promise((resolve) => { setImmediate(() => { setImmediate(resolve); }); }),
};

export class Client {
  readonly #options: ClientOptions;
  readonly #limits: ClientLimits;
  readonly #clock: Clock;
  readonly #random: () => number;
  readonly #wire: Wire;
  readonly #fold: Fold;
  readonly #copies: Copies;
  readonly #sending: Sending;
  readonly #questions: Questions;
  readonly #waiters = new Set<() => void>();
  readonly #root: string;
  /** Ends with `close`. */
  readonly #closing = new AbortController();
  /** Of the present connection. What is asked on it ends with it; commands do not. */
  #line: { readonly socket: string; readonly over: AbortSignal; readonly leave: (end: End) => void } | undefined;
  /** Whether the present connection has begun with `hello`. */
  #isGreeted = false;
  /** How often another ledger was found in place of the one this client followed. */
  #replacements = 0;
  /** The process whose capabilities are known. */
  #known: Ulid | undefined;
  #phase: Phase = "idle";

  problem: Problem | undefined;
  /** How far the check of the ledger is. */
  progress: ServerStatus["progress"];
  /** Why there is no connection, and since when. */
  interruption: { readonly why: End["why"]; readonly since: number } | undefined;
  capabilities: Capabilities | undefined;

  constructor(options: ClientOptions) {
    const { name, clock = systemClock, random = Math.random, limits = {} } = options;
    this.#options = options;
    this.#root = realpathSync.native(options.root);
    this.#limits = { ...LIMITS, ...limits };
    this.#clock = clock;
    this.#random = random;
    this.#wire = new Wire(name, clock);
    this.#fold = new Fold({
      event: (event, isNow) => {
        options.onEvent?.(event, isNow);
        this.#copies.event(event, isNow);
      },
      caughtUp: () => this.#copies.caughtUp(),
      otherRules: () => this.#copies.void(),
    });
    this.#copies = new Copies({ clock, isConnected: () => this.#line !== undefined, position: () => this.#fold.cursor, changed: () => this.#changed(), query: (operation, params, headers) => this.#query(operation, params, headers) });
    this.#questions = new Questions({
      sessions: this.#fold.sessions, view: (session) => this.view("getSession", { session }),
      asked: (question) => options.onQuestion?.(question), closed: (question) => options.onQuestionClosed?.(question),
    });
    const client = this;
    this.#sending = new Sending({
      clock, random, limits: this.#limits,
      line: {
        get isConnected() { return client.#isGreeted; },
        get isReadOnly() { return client.#fold.status?.state === "read_only"; },
        get instance() { return client.instance; },
        get seen() { return client.cursor; },
        blocks: (operation) => this.blocks(operation), request: (request, waitMs) => this.#request(request, waitMs), until: (holds) => this.until(holds), pause: (ms) => this.#pause(ms),
        diverged: () => this.#line?.leave({ why: "other_history" }), changed: () => this.#changed(),
      },
    });
  }

  // ---- what can be seen

  get phase(): Phase { return this.#phase; }
  /** The last event that was applied. */
  get cursor(): Cursor | undefined { return this.#fold.cursor; }
  get project(): Ulid | undefined { return this.#fold.server?.project; }
  /** The process of the server. */
  get instance(): Ulid | undefined { return this.#fold.server?.instance; }
  get status(): ServerStatus | undefined { return this.#fold.status; }
  /** As the present connection has told it. What is true of a session or a job that is not in here says a query. */
  get sessions(): Fold["sessions"] { return this.#fold.sessions; }
  get jobs(): Fold["jobs"] { return this.#fold.jobs; }
  get doing(): Fold["doing"] { return this.#fold.doing; }
  /** Text of the agent that is being written, by call. Never verified. */
  get words(): ReadonlyMap<Ulid, LiveWords> { return this.#fold.words; }
  /** By session. */
  get questions(): ReadonlyMap<Ulid, Question> { return this.#questions.open; }
  /** Commands on their way, by key. */
  get commands(): ReadonlyMap<string, Readonly<OpenCommand>> { return this.#sending.open; }
  /** The newest that is known about the label of a claim. */
  label(claim: Ulid): KnownLabel | undefined { return this.#copies.label(claim); }

  /** Why this command cannot be sent now, or `undefined`. Nothing is kept to be sent later. */
  blocks(operation: CommandOperation): Problem | undefined {
    if (this.#phase !== "live" && this.#phase !== "behind") return NOT_NOW;
    if (this.#fold.status?.state === "read_only" && !WHILE_READ_ONLY.has(operation)) return READ_ONLY;
    if (this.#phase === "behind" && !WHILE_BEHIND.has(operation)) return CATCHING_UP;
    return this.capabilities && !this.capabilities.operations.includes(operation) ? MISSING : undefined;
  }

  // ---- what can be done

  /** Begins, or goes on after `failed`: then it stands for the key press of a person. `launch` replaces the launcher for once, for an offer that was accepted. */
  start(launch = this.#options.launch): void {
    if (this.#phase === "closed") throw new ClientError(CLOSED);
    if (this.#phase !== "idle" && this.#phase !== "failed") return;
    this.problem = undefined;
    this.#run(launch).catch((error: unknown) => {
      // A mistake here or in a listener. It must not look like a server that is quiet.
      if (this.#phase !== "closed") this.#fail({ code: "internal", message: `The client made a mistake: ${error instanceof Error ? error.message : String(error)}` });
    });
  }

  close(): void {
    if (this.#phase === "closed") return;
    this.#closing.abort();
    this.#disconnected();
    this.#to("closed");
  }

  /** Resolves when `holds`. It is asked after every change. Fails when this client is closed. */
  until(holds: () => boolean): Promise<void> {
    return new Promise((resolve, reject) => {
      const look = () => {
        if (this.#phase !== "closed" && !holds()) return void this.#waiters.add(look);
        this.#waiters.delete(look);
        if (this.#phase === "closed") reject(new ClientError(CLOSED));
        else resolve();
      };
      look();
    });
  }

  /** Sends a command. Resolves when it is certain what became of it; until then it is in `commands`. */
  send<Op extends CommandOperation>(operation: Op, input?: CommandInput<Op>): Promise<Outcome<Op>> { return this.#sending.send(operation, input); }

  /** Reads once. Fails with the refusal of the server. */
  async read<Op extends Exclude<QueryOperation, "getBlob" | "streamEvents">>(operation: Op, params?: Partial<Params<Op>>): Promise<Ok<Op>> {
    const reply = await this.#query(operation, params);
    if (reply.kind !== "answer") throw new ClientError(problemOf(reply));
    return reply.body as Ok<Op>;
  }

  /** Reads, and reads again whenever an event says that the answer may be another one now. Close it when nobody looks at it. */
  view<Op extends ViewOperation>(operation: Op, params: Partial<Params<Op>> = {}): View<Op> { return this.#copies.open(operation, params) as unknown as View<Op>; }

  /** Waits for the end of a job, however many connections and servers that takes. The frame that says so may be lost with a connection, so the server is asked after each. */
  async finished(job: Ulid): Promise<Job> {
    for (;;) {
      await this.until(() => this.#phase === "live");
      const { catchUps } = this.#fold;
      const reply = await this.#query("getJob", { job });
      if (reply.kind === "error" && !WAITS.has(reply.error.code) && reply.error.code !== "stopping") throw new ClientError(reply.error);
      if (reply.kind !== "answer") {
        await this.#pause(this.#limits.reconnectMs);
        continue;
      }
      const now = reply.body as Job;
      if (FINAL.has(now.state)) return now;
      await this.until(() => this.#fold.catchUps !== catchUps || FINAL.has(this.jobs.get(job)?.state ?? ""));
    }
  }

  // ---- requests

  #request(request: Request, waitMs: number): Promise<Reply> {
    return this.#line ? this.#wire.ask(this.#line.socket, request, waitMs, this.#closing.signal) : Promise.resolve(NOBODY);
  }

  async #query(operation: QueryOperation, params: Readonly<Record<string, unknown>> = {}, headers: Readonly<Record<string, string>> = {}): Promise<Reply> {
    const { attempts, answerMs } = this.#limits;
    const line = this.#line;
    for (let attempt = 1; ; attempt++) {
      if (!line || line.over.aborted) return NOBODY;
      const reply = await this.#wire.ask(line.socket, { ...requestOf(operation, params), headers }, answerMs, line.over);
      if (reply.kind === "answer") return reply;
      const error = reply.kind === "error" ? reply.error : undefined;
      const isWait = error !== undefined && WAITS.has(error.code);
      if (attempt >= (isWait ? attempts : !error || error.code === "internal" ? 2 : 1)) return reply;
      await this.#pause(patience(error ?? {}, this.#limits, this.#random), line.over);
    }
  }

  // ---- the connection

  async #run(launch: Launch | undefined): Promise<void> {
    const { reconnectMs, reconnectMaxMs, restartMs } = this.#limits;
    if (launch && !await this.#launch(launch)) return;
    /** Attempts since the last time everything was there. */
    let failures = 0;
    let refused = 0;
    /** The server has said that it ends. Until then a new one has to be there; this client does not start one. */
    let deadline: { at: number; problem: Problem } | undefined;
    const faults = { at: "", count: 0 };
    for (;;) {
      const { catchUps } = this.#fold;
      const end = await this.#connect();
      const isGreeted = this.#isGreeted;
      if (this.#closing.signal.aborted) return;
      this.#disconnected();
      if (this.#fold.catchUps !== catchUps) [failures, faults.count] = [0, 0];
      if (isGreeted) deadline = undefined;
      refused = !isGreeted && (end.why === "refused" || end.why === "silent") ? refused + 1 : 0;

      switch (end.why) {
        case "failed": return this.#fail(end.problem);
        case "stopping": return this.#fail(STOPPED);
        case "restarting":
        // Without having heard `bye`, so nobody knows whether another server follows.
        case "leaving":
          deadline ??= { at: this.#clock.monotonic() + restartMs, problem: end.why === "leaving" ? STOPPED : NOT_BACK };
          break;
        case "fault":
        case "other_history": {
          const at = end.why === "fault" ? this.cursor ?? "" : end.why;
          Object.assign(faults, { at, count: at === faults.at ? faults.count + 1 : 1 });
          if (faults.count >= FAULTS) return this.#fail(end.why === "fault" ? BROKEN : CHANGING);
          if (end.why === "other_history") this.#replaced();
        }
      }
      this.interruption = { why: end.why, since: this.interruption?.since ?? this.#clock.now() };
      this.#to("offline");
      const ceiling = Math.min(reconnectMs * 2 ** failures++, reconnectMaxMs);
      await this.#pause(Math.max(this.#random() * ceiling, end.why === "busy" ? end.waitMs : 0));
      if (this.#closing.signal.aborted) return;
      if (deadline) {
        if (this.#clock.monotonic() >= deadline.at) return this.#fail(deadline.problem);
      } else if (refused >= REFUSED && launch) {
        refused = 0;
        if (!await this.#launch(launch)) return;
      }
    }
  }

  /** Whether to go on. Only the launcher can tell whether there is a server, because it looks at the lock. */
  async #launch(launch: Launch): Promise<boolean> {
    const { signal } = this.#closing;
    this.#to("launching");
    let over = false;
    const watch = async () => {
      for (;;) {
        await this.#pause(LOOK_MS);
        if (over || signal.aborted) return;
        const published = publishedServer(this.#root);
        const reply = published && await this.#wire.ask(published.socket, requestOf("getHealth"), LOOK_MS, signal);
        if (!over && reply?.kind === "answer") this.#progress((reply.body as Health).status.progress);
      }
    };
    void watch();
    const line = await launch().finally(() => { over = true; });
    if (signal.aborted) return false;
    if (line.ok) this.problem = undefined;
    // It lives, so there is nothing to start, and it may go on at any moment. The person can read what would end it.
    else if (line.error.code === "server_unresponsive") this.problem = line.error;
    else this.#fail(line.error);
    return this.#phase !== "failed";
  }

  /** From the first question to the end of the connection. */
  async #connect(): Promise<End> {
    this.#isGreeted = false;
    const found = await this.#identify();
    if ("why" in found) return found;
    const { socket, instance } = found;
    const over = new AbortController();
    let end: End | undefined;
    const leave = (why: End) => {
      end ??= why;
      over.abort();
    };
    const closed = () => leave({ why: "ended" });
    this.#closing.signal.addEventListener("abort", closed);
    this.#line = { socket, over: over.signal, leave };
    const watchdog = new Watchdog(this.#clock, () => leave({ why: "silent" }));
    try {
      const missing = await this.#prepare(instance);
      if (missing) return end ?? missing;
      watchdog.arm(this.#limits.helloMs);
      const response = await this.#wire.open(socket, { method: "GET", path: `/v1/events?after=${this.cursor ?? "start"}`, headers: { Accept: "text/event-stream" } }, over.signal).catch(whyNot);
      if (typeof response === "string") return end ?? { why: response === "refused" ? "refused" : "ended" };
      if (response.status !== 200) {
        const refusal = await response.text().catch(() => "");
        return end ?? this.#endOf(refusalOf(response.status, refusal));
      }
      const parser = new FrameParser();
      const reader = response.body!.getReader() as { read(): Promise<{ done: boolean; value?: Uint8Array }> };
      for (;;) {
        // Only this may fail because of the connection. Whatever else throws is a mistake here or in a listener.
        const { done, value } = await reader.read().catch(() => ({ done: true, value: undefined }));
        if (end || done) return end ?? { why: this.#fold.bye ?? "ended" };
        const taken = this.#take(parser, value!, instance);
        if (taken !== "ok") return { why: taken };
        // Until `hello` is there completely, its own time runs.
        if (this.#isGreeted) watchdog.arm(this.#fold.heartbeatMs! * this.#limits.silentHeartbeats);
        this.#changed();
      }
    } finally {
      watchdog.stop();
      this.#closing.signal.removeEventListener("abort", closed);
      over.abort();
    }
  }

  /** What has to be known before the stream begins: what this server can do, and where to begin. */
  async #prepare(instance: Ulid): Promise<End | undefined> {
    const ask = (operation: "getCapabilities" | "getProject") => this.#request(requestOf(operation), this.#limits.helloMs);
    if (this.#known !== instance) {
      const reply = await ask("getCapabilities");
      if (reply.kind !== "answer") return this.#endOf(reply);
      this.capabilities = reply.body as Capabilities;
      this.#known = instance;
    }
    if (this.cursor !== undefined) return undefined;
    // Where the program wants to go on, unless that was another ledger.
    const { after } = this.#options;
    if (after === "start") return undefined;
    if (after !== undefined && this.#replacements === 0) this.#fold.cursor = after;
    else {
      const reply = await ask("getProject");
      if (reply.kind !== "answer") return this.#endOf(reply);
      this.#fold.cursor = (reply.body as Project).cursor;
    }
    return undefined;
  }

  /** The server that has published itself in our folder, once it is ready and has named that folder. */
  async #identify(): Promise<{ socket: string; instance: Ulid } | End> {
    let [step, since] = ["", this.#clock.monotonic()];
    for (;;) {
      const published = publishedServer(this.#root);
      if (!published) return { why: "refused" };
      const reply = await this.#wire.ask(published.socket, requestOf("getHealth"), this.#limits.helloMs, this.#closing.signal);
      if (reply.kind !== "answer") return this.#endOf(reply);
      const { api, status, project, instance } = reply.body as Health;
      if (api.major !== API_VERSION.major) return { why: "failed", problem: WRONG_VERSION };
      if (status.state === "stopping") return { why: "leaving" };
      if (status.state !== "starting") return project?.root === this.#root ? { socket: published.socket, instance } : { why: "failed", problem: WRONG_PROJECT };
      // However long the check takes, it is not stuck as long as it moves.
      const now = `${instance} ${status.progress?.done}`;
      if (now !== step) [step, since] = [now, this.#clock.monotonic()];
      if (this.#clock.monotonic() - since > this.#limits.startStallMs) return { why: "silent" };
      this.#to("checking");
      this.#progress(status.progress);
      await this.#pause(LOOK_MS);
      if (this.#closing.signal.aborted) return { why: "ended" };
    }
  }

  /** What it means for a connection that a question before it was not answered. */
  #endOf(reply: Reply): End {
    if (reply.kind !== "error") return { why: reply.kind === "none" && reply.why !== "cut" ? reply.why : "ended" };
    const { error } = reply;
    switch (error.code) {
      case "stopping": return { why: "leaving" };
      case "history_diverged":
      // This client sends only what a server has given it.
      case "invalid_cursor": return { why: "other_history" };
      case "starting":
      case "overloaded":
      case "internal":
      case "too_many_streams": return { why: "busy", waitMs: patience(error, this.#limits, this.#random) };
      default: return { why: "failed", problem: error };
    }
  }

  /** Applies the frames in these bytes. */
  #take(parser: FrameParser, bytes: Uint8Array, instance: Ulid): "ok" | "fault" | "other_history" | "ended" {
    let frames;
    try {
      frames = parser.push(bytes);
    } catch {
      return "fault";
    }
    for (const frame of frames) {
      // `hello` comes first and once. After a listener has closed this client nothing may follow.
      if ((frame.event === "hello") === this.#isGreeted) return "fault";
      // Somebody else than the server that has named our folder. It has to name it as well.
      if (frame.event === "hello" && frame.data.instance !== instance) return "ended";
      const taken = this.#fold.take(frame);
      if (taken !== "ok") return taken === "gap" ? "fault" : taken;
      if (frame.event === "hello") {
        this.#isGreeted = true;
        this.#to("loading");
        this.#copies.connected();
      }
      if (frame.event === "caught_up") {
        this.interruption = this.problem = undefined;
        this.#to("live");
      }
      if (frame.event === "behind") {
        this.#copies.notLive();
        this.#to("behind");
      }
    }
    return "ok";
  }

  #disconnected(): void {
    this.#line = undefined;
    this.#isGreeted = false;
    this.#fold.disconnected();
    this.#copies.notLive();
  }

  #replaced(): void {
    this.#replacements++;
    this.#fold.forget();
    this.#copies.void();
    this.#questions.forget();
    this.#options.onReplaced?.();
  }

  #fail(problem: Problem): void {
    this.#disconnected();
    this.problem = problem;
    this.#to("failed");
  }

  #progress(progress: ServerStatus["progress"]): void {
    this.progress = progress;
    this.#changed();
  }

  #to(phase: Phase): void {
    if (this.#phase === phase || this.#phase === "closed") return;
    this.#phase = phase;
    if (phase !== "checking" && phase !== "launching") this.progress = undefined;
    this.#changed();
  }

  #changed(): void {
    this.#questions.look();
    for (const look of [...this.#waiters]) look();
    this.#options.onChange?.();
  }

  #pause(ms: number, signal = this.#closing.signal): Promise<void> {
    return new Promise((resolve) => {
      if (signal.aborted) return resolve();
      const over = () => {
        cancel();
        signal.removeEventListener("abort", over);
        resolve();
      };
      const cancel = this.#clock.after(ms, over);
      signal.addEventListener("abort", over);
    });
  }
}

/** Starts, and resolves when everything up to the present is there. Fails with what a person has to know. */
export async function connect(options: ClientOptions): Promise<Client> {
  const client = new Client(options);
  client.start();
  await client.until(() => client.phase === "live" || client.phase === "failed");
  const { problem } = client;
  if (client.phase === "live") return client;
  client.close();
  throw new ClientError(problem!);
}

/** Says that nothing has come for a while. */
class Watchdog {
  readonly #clock: Clock;
  readonly #bark: () => void;
  #cancel = () => {};

  constructor(clock: Clock, bark: () => void) {
    this.#clock = clock;
    this.#bark = bark;
  }

  arm(ms: number): void {
    this.#cancel();
    const due = this.#clock.monotonic() + ms;
    this.#cancel = this.#clock.after(ms, () => {
      // Late, so it was this process that did not run, after Ctrl-Z for example. What has arrived meanwhile is read first.
      if (this.#clock.monotonic() - due > OVERDUE_MS) this.#cancel = this.#clock.after(OVERDUE_MS, this.#bark);
      else this.#bark();
    });
  }
  stop(): void { this.#cancel(); }
}

// SPDX-License-Identifier: AGPL-3.0-only

// A real server is killed again and again, at random moments and at random steps of its starts, commands and stops, while
// clients send commands and repeat keys. What the clients were told is compared with the ledger, which is read without the
// kernel. `CRASH_ROUNDS` and `CRASH_SEED` make it longer or other.

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { test } from "node:test";
import { Random } from "../../../kernel/test/support/random.ts";
import { cursorOf } from "../../src/ports/index.ts";
import type { ErrorView } from "../support/check.ts";
import { TestClient } from "../support/client.ts";
import { type ServerProcess, startProcess } from "../support/process.ts";
import { ledgerOf } from "../support/project.ts";
import type { StreamReader } from "../support/stream.ts";
import { type ManyClaims, assertBlobs, inChild, lockFile, projectWithClaims, recover } from "./support.ts";

const ROUNDS = Number(process.env["CRASH_ROUNDS"] ?? 12);
const SEED = Number(process.env["CRASH_SEED"] ?? 1);
const CLAIMS = 120;

const COMMAND_STEPS = ["command.validated", "sync.file", "sync.folder", "blob.written", "commit.enter", "append.before", "append.partial", "sync.before", "sync.after", "publish.before", "publish.after", "respond.before"];
const START_STEPS = ["start.inspect", "start.lock", "lock.judged_stale", "lock.claimed", "lock.acquired", "start.room", "start.load", "load.slice", "start.recover", "recovery.settings", "append.before", "append.partial", "sync.before", "sync.after", "start.ready"];
const SYNC_STEPS = ["sync.file", "sync.folder", "sync.before"];
const STOP_STEPS = ["stop.jobs", "stop.sessions", "stop.commands", "stop.streams", "stop.listener", "stop.writer"];

type Fate = readonly [name: string, step: string];
/** Each of them has once shown a mistake, or is the only one that can show it. */
const ALWAYS: readonly Fate[] = [["disk", "sync.before"], ["step", "append.partial"], ["step", "sync.after"], ["start", "start.recover"], ["stop", "stop.writer"], ["end", ""], ["moment", ""]];

type Call = { readonly events: number } & (
  | { readonly operation: "sendInput"; readonly params: { session: string }; readonly body: { text: string; mode: "queue" } }
  | { readonly operation: "recordDecisions"; readonly body: { decisions: { decision: "reject"; claim: string; version: number }[] } }
);
/** What the clients know about a key. */
interface Told { readonly key: string; readonly call: Call; seen: string; cursor?: string; /** The last answer was that it is not recorded, and nobody has sent it since. */ isAbsent: boolean; isBusy: boolean }

class Clients {
  readonly told: Told[] = [];
  /** Positions and IDs of all frames that anybody has seen. */
  readonly frames = new Map<number, string>();
  isDiskBad = false;
  readonly #random: Random;
  readonly #project: ManyClaims;
  #claims: number = 0;
  #count = 0;

  constructor(random: Random, project: ManyClaims) {
    this.#random = random;
    this.#project = project;
  }

  #newCall(): Call {
    if (this.#claims < CLAIMS && this.#random.int(0, 1) === 0) {
      const claims = this.#project.claims.slice(this.#claims, this.#claims += this.#random.int(1, 3));
      return { operation: "recordDecisions", body: { decisions: claims.map(({ id }) => ({ decision: "reject", claim: id, version: 1 })) }, events: claims.length };
    }
    return { operation: "sendInput", params: { session: this.#project.session }, body: { text: `message ${++this.#count} ${"x".repeat(this.#random.int(0, 60_000))}`, mode: "queue" }, events: 2 };
  }

  /** One client, until the server is gone. */
  async work(client: TestClient, isOver: () => boolean): Promise<void> {
    while (!isOver()) {
      const idle = this.told.filter(({ isBusy }) => !isBusy);
      // First of all, as the contract says, those that nobody has heard of again.
      const doubtful = idle.filter(({ cursor, isAbsent }) => cursor === undefined && !isAbsent);
      const known = doubtful.length > 0 ? this.#random.pick(doubtful) : idle.length > 0 && this.#random.int(0, 9) < 4 ? this.#random.pick(idle) : undefined;
      const entry = known ?? { key: randomUUID(), call: this.#newCall(), seen: "", isAbsent: true, isBusy: false };
      if (!known) this.told.push(entry);
      entry.isBusy = true;
      try {
        if (known && this.#random.int(0, 2) === 0) await this.#ask(client, entry);
        else await this.#send(client, entry);
      } finally {
        entry.isBusy = false;
      }
    }
  }

  async #send(client: TestClient, entry: Told): Promise<void> {
    const wasAbsent = entry.isAbsent;
    entry.isAbsent = false;
    const { operation, body, ...rest } = entry.call as Extract<Call, { operation: "sendInput" }>;
    const send = () => client.call(operation, { key: entry.key, body, ...("params" in rest && { params: rest.params }) });
    // Sometimes a client is impatient and sends it again at once.
    const answers = await Promise.allSettled(this.#random.int(0, 5) === 0 ? [send(), send()] : [send()]);
    const wasRecorded = entry.cursor !== undefined;
    /** What the answers say about the command. A connection that broke says nothing. */
    const said = new Set<string | undefined>();
    let first = 0;
    for (const answer of answers) {
      if (answer.status === "rejected") {
        said.add(undefined);
        continue;
      }
      if (answer.value.status < 300) {
        const { cursor, changed } = answer.value.ok() as unknown as { cursor: string; changed: boolean };
        assert.ok(changed, entry.key);
        const isReplay = answer.value.headers.get("idempotency-replayed") === "true";
        assert.equal(cursor, entry.cursor ??= cursor, "another answer for the same key");
        if (!isReplay) assert.ok(!wasRecorded && first++ === 0, "it was done again");
        else if (wasAbsent) assert.equal(answers.length, 2, "it was called not recorded");
        continue;
      }
      const error = this.#errorOf(answer.value);
      assert.ok(["stopping", "command_in_progress", "idempotency_key_reused", ...(this.isDiskBad ? ["read_only", "outcome_unknown"] : [])].includes(error.code), `${operation}: ${JSON.stringify(error)}`);
      said.add(error.applied);
      // A key that was called not recorded is closed as long as this server lives.
      if (error.code === "idempotency_key_reused") assert.ok(wasAbsent, "a key was refused that nobody has closed");
    }
    // Not by this attempt: what was known before still holds.
    entry.isAbsent = entry.cursor === undefined && [...said].every((applied) => applied === "no" || (applied === "not_by_this_attempt" && wasAbsent));
  }

  async #ask(client: TestClient, entry: Told): Promise<void> {
    const answer = await client.call("getCommand", { params: { key: entry.key } }).catch(() => undefined);
    if (!answer || answer.status >= 300) return;
    const outcome = answer.ok();
    if (outcome.state === "recorded") {
      assert.ok(outcome.cursor, "it says that something is recorded, but not where");
      if (entry.cursor !== undefined) assert.equal(outcome.cursor, entry.cursor);
      assert.equal(entry.isAbsent, false, "it was called not recorded");
      entry.cursor = outcome.cursor;
    } else if (!this.isDiskBad || outcome.state !== "unknown") {
      assert.equal(outcome.state, "not_recorded", "nobody is sending it, and the server says that it does not know");
      assert.equal(entry.cursor, undefined, "it was called recorded");
      entry.isAbsent = true;
    }
  }

  #errorOf(answer: { refused(code: string): ErrorView }): ErrorView {
    let error: ErrorView | undefined;
    try { answer.refused("?"); } catch (cause) { error = (JSON.parse((cause as Error).message.replace(/^\w+: /, "").split("\n")[0]!) as { error: ErrorView }).error; }
    return error!;
  }

  async watch(stream: StreamReader): Promise<void> {
    while (await stream.next().catch(() => undefined));
    for (const { data } of stream.ledger) {
      assert.equal(this.frames.get(data.seq) ?? data.id, data.id, "two events at one position");
      this.frames.set(data.seq, data.id);
    }
  }

  /** What they were told is what the ledger says. */
  check(root: string): void {
    const events = ledgerOf(root);
    assert.deepEqual(events.map(({ seq }) => seq), events.map((_, index) => index));
    for (const { key, call, cursor, isAbsent } of this.told) {
      const own = events.filter(({ command }) => command?.key === key);
      if (cursor !== undefined) assert.equal(own.at(-1) && cursorOf(own.at(-1)!), cursor, `${call.operation} was acknowledged`);
      if (isAbsent) assert.equal(own.length, 0, `${call.operation} was called not recorded`);
      assert.ok(own.length === 0 || own.length === call.events, `${own.length} of ${call.events} events`);
    }
    for (const [seq, id] of this.frames) assert.equal(events[seq]?.id, id, "a frame showed an event that is gone");
    assertBlobs(root, events, "after a crash");
  }
}

test(`WRITER-01 killed at ${ROUNDS} random moments and steps, with repeated keys: what clients were told is what the ledger says, once, and no start asks a person`, { timeout: 60_000 + ROUNDS * 5_000 }, async () => {
  const random = new Random(SEED);
  const project = projectWithClaims(CLAIMS);
  const { root } = project;
  // A source of their own, because how much the clients do depends on the machine, and the plan below should not.
  const clients = new Clients(new Random(-SEED), project);
  const died: number[] = [];
  const ended: number[] = [];
  const fates: string[] = [];
  /** A process was killed in the middle of a write, and nobody has recovered the ledger since. */
  let mayBeTorn = false;

  /** In every run, in an order of its own. Everything else is drawn. */
  const always = ALWAYS.map((fate) => ({ fate, at: random.next() })).toSorted((a, b) => a.at - b.at).map(({ fate }) => fate);
  const drawn = (): Fate => {
    const fate = random.pick(["moment", "moment", "step", "step", "start", "stop", "disk", "end"]);
    return [fate, random.pick(fate === "start" ? START_STEPS : fate === "stop" ? STOP_STEPS : fate === "disk" ? SYNC_STEPS : COMMAND_STEPS)];
  };

  /** Starts it as the launcher would, and does for a torn end what a person would. */
  async function start(fault = {}): Promise<ServerProcess> {
    const server = await inChild(root, fault);
    if (server.line?.ok) return server;
    const { code, details } = server.line!.error;
    assert.deepEqual([code, mayBeTorn], ["ledger_torn", true], `${fates.at(-1)}: ${JSON.stringify(details)}`);
    mayBeTorn = false;
    recover(root);
    return start(fault);
  }

  async function round(count: number): Promise<void> {
    const [fate, step] = always[count] ?? drawn();
    if (fate === "start") {
      const dying = await startProcess(root, { step, from: "", after: step === "append.partial" || always[count] ? 0 : random.int(0, 1) });
      fates.push(`start ${step}`);
      mayBeTorn ||= step === "append.partial";
      if (dying.line === undefined) died.push(dying.pid);
      else dying.signal("SIGKILL");
      await dying.exited;
      if (dying.line?.ok) died.push(dying.pid);
      if (!mayBeTorn) clients.check(root);
      return;
    }
    const isLate = fate === "disk" && always[count] === undefined && random.int(0, 1) === 1;
    const server = await start(fate === "step" || fate === "stop" ? { at: [step] } : fate === "disk" ? { at: isLate ? ["stop.jobs", step] : [step], fails: true } : {});
    clients.isDiskBad = fate === "disk";
    mayBeTorn = fate === "step" && step === "append.partial";
    clients.check(root);
    const recorded = ledgerOf(root).flatMap(({ type, data }) => (type === "ledger.lock_recovered" ? [data.pid] : []));
    assert.ok(ended.every((pid) => !recorded.includes(pid)), "a stop in good order was taken for a crash");
    fates.push(fate === "moment" || fate === "end" ? fate : `${fate} ${step}${isLate ? " while stopping" : ""}`);

    let isOver = false;
    const exited = server.exited.finally(() => { isOver = true; });
    const { client } = server;
    const cursors = ledgerOf(root).map(cursorOf);
    const head = cursors.at(-1)!;
    const streams = [await client.stream(), await client.stream(random.pick(cursors))].map((stream) => clients.watch(stream));
    const working = Array.from({ length: 4 }, () => clients.work(new TestClient(client.socket, head), () => isOver));
    await new Promise((resolve) => { setTimeout(resolve, random.int(5, 250)); });
    if (fate === "moment") server.signal("SIGKILL");
    if (fate === "stop" || fate === "end" || fate === "disk") server.signal("SIGTERM");
    const { code, signal } = await exited;
    await Promise.all([...working, ...streams]);
    if (signal === "SIGKILL") died.push(server.pid);
    else {
      assert.deepEqual([code, existsSync(lockFile(root))], [0, false], fates.at(-1));
      ended.push(server.pid);
    }
    if (!mayBeTorn) clients.check(root);
  }

  try {
    for (let count = 0; count < ROUNDS; count++) await round(count);
  } catch (error) {
    throw new Error(`seed ${SEED}, after: ${fates.join("; ")}`, { cause: error });
  }
  const last = await start();
  clients.check(root);
  const recorded = new Set(ledgerOf(root).flatMap(({ type, data }) => (type === "ledger.lock_recovered" ? [data.pid] : [])));
  assert.ok(ended.every((pid) => !recorded.has(pid)));
  last.signal("SIGTERM");
  assert.equal((await last.exited).code, 0);
  if (process.env["CRASH_ROUNDS"]) console.log(`${clients.told.length} commands, ${clients.told.filter(({ cursor }) => cursor).length} acknowledged, ${clients.frames.size} frames, ${died.length} killed, ${ended.length} ended\n${fates.join("; ")}`);
  assert.ok(died.length > 0 && clients.told.some(({ cursor }) => cursor !== undefined));
});

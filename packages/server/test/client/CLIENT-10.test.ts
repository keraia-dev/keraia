// SPDX-License-Identifier: AGPL-3.0-only

// `keraia-kernel ingest` and `build` do not exist yet. In their place ./kernel-child.ts writes one event to the glossary.

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { LedgerError, type LockOwner, type LockState } from "@keraia/kernel/core";
import { type KernelCommand, runKernelCommand } from "../../src/client/kernel-command.ts";
import { ClientError } from "../../src/client/problem.ts";
import { eventually as really } from "../start/processes.ts";
import { PATIENT, canonical, eventsFile, lockFile, runFile, scratch, told } from "../start/support.ts";
import { startProcess } from "../support/process.ts";
import { newProject } from "../support/project.ts";
import { ManualClock } from "../support/seams.ts";
import { ScriptedServer } from "./scripted.ts";
import type { Stop } from "./server-child.ts";
import { eventually } from "./support.ts";

const serve = (root: string, stop: Stop = {}) => startProcess(root, undefined, ([bun]) => [bun!, join(import.meta.dirname, "server-child.ts"), root, JSON.stringify(stop)]);
/** Nothing moves for so long, in real milliseconds, before the command gives up. */
const STALL = 2_000;
interface Line { ok: boolean; by?: string; cursor?: string; error?: { code: string; details?: Record<string, unknown> } }
async function run(root: string, { key = randomUUID(), term = "Term" } = {}): Promise<{ code: number | null; line: Line }> {
  const { code, output, errors } = await told([process.execPath, join(import.meta.dirname, "kernel-child.ts"), root, key, term, String(STALL)], root);
  assert.equal(output.split("\n").length, 2, `one line, not: ${output}${errors}`);
  return { code, line: JSON.parse(output) as Line };
}
const eventsWith = (root: string, key: string) => readFileSync(eventsFile(root), "utf8").split("\n").filter((line) => line.includes(key)).map((line) => (JSON.parse(line) as { type: string }).type);
/** A file that lets a server go on that stands still, and the one with which it says that it does. */
const gate = (): { until: string; reached: () => boolean; open: () => void } => {
  const until = join(scratch(), "go");
  return { until, reached: () => existsSync(`${until}.reached`), open: () => writeFileSync(until, "") };
};

describe("CLIENT-10", () => {
  test("CLIENT-10 (a) the server is ready: the command goes through it, with its own key", PATIENT, async () => {
    const root = canonical(newProject());
    await serve(root);
    const lock = readFileSync(lockFile(root), "utf8");
    const key = randomUUID();
    assert.deepEqual(await run(root, { key }).then(({ code, line }) => [code, line.ok, line.by]), [0, true, "server"]);
    assert.deepEqual(eventsWith(root, key), ["glossary.updated"]);
    assert.deepEqual(await run(root, { key }).then(({ code, line }) => [code, line.by]), [0, "server"], "the same key again");
    assert.deepEqual(eventsWith(root, key), ["glossary.updated"]);
    assert.equal(readFileSync(lockFile(root), "utf8"), lock);
  });

  test("CLIENT-10 (b) the server is starting: the command waits, and goes through it when it is ready", PATIENT, async () => {
    const root = canonical(newProject());
    const { until, reached, open } = gate();
    // It is not ready for longer than the helper waits.
    serve(root, { at: "start.recover", until, afterReady: false, isAsync: true }).catch(() => {});
    await really("the start stands still", reached);
    const before = readFileSync(eventsFile(root));
    const refused = await run(root);
    assert.deepEqual([refused.code, refused.line.error!.code], [4, "server_unresponsive"]);
    assert.equal(refused.line.error!.details!["pid"], (JSON.parse(readFileSync(lockFile(root), "utf8")) as LockOwner).pid);
    assert.deepEqual(readFileSync(eventsFile(root)), before);

    const key = randomUUID();
    const waiting = run(root, { key });
    await new Promise((resolve) => { setTimeout(resolve, STALL / 4); });
    open();
    assert.deepEqual(await waiting.then(({ code, line }) => [code, line.by]), [0, "server"]);
    assert.deepEqual(eventsWith(root, key), ["glossary.updated"]);
  });

  test("CLIENT-10 (c) the server is stopping and its socket is gone: the command waits for the lock and then writes itself", PATIENT, async () => {
    const root = canonical(newProject());
    const { until, reached, open } = gate();
    const server = await serve(root, { at: "stop.writer", until });
    server.signal("SIGTERM");
    await really("the stop stands still", reached);
    assert.ok(!existsSync(runFile(root, "server.sock")) && existsSync(lockFile(root)), "the socket is gone, and the lock is not");
    const before = readFileSync(eventsFile(root));
    const refused = await run(root);
    assert.deepEqual([refused.code, refused.line.error!.code, refused.line.error!.details!["pid"]], [4, "server_unresponsive", server.pid]);
    assert.deepEqual(readFileSync(eventsFile(root)), before);

    const key = randomUUID();
    const waiting = run(root, { key });
    await new Promise((resolve) => { setTimeout(resolve, STALL / 4); });
    open();
    assert.deepEqual(await waiting.then(({ code, line }) => [code, line.by]), [0, "kernel"]);
    assert.deepEqual(eventsWith(root, key), ["glossary.updated"]);
    assert.equal(existsSync(lockFile(root)), false);
  });

  test("CLIENT-10 (d) the server is dead, and its lock and socket are there: the command takes the lock and writes itself", PATIENT, async () => {
    const root = canonical(newProject());
    const server = await serve(root);
    server.signal("SIGKILL");
    await server.exited;
    assert.ok(existsSync(runFile(root, "server.sock")) && existsSync(lockFile(root)));
    const key = randomUUID();
    assert.deepEqual(await run(root, { key }).then(({ code, line }) => [code, line.by]), [0, "kernel"]);
    assert.deepEqual(eventsWith(root, key), ["glossary.updated"]);
    assert.ok(readFileSync(eventsFile(root), "utf8").includes("ledger.lock_recovered"));
    // The next server takes the ledger for one of this machine.
    const next = await serve(root);
    assert.ok(next.line?.ok, next.log());
  });

  test("CLIENT-10 (e) the server does not move: nothing is written, not even when it goes on", PATIENT, async () => {
    const root = canonical(newProject());
    const server = await serve(root);
    const before = readFileSync(eventsFile(root));
    server.signal("SIGSTOP");
    const key = randomUUID();
    const refused = await run(root, { key });
    assert.deepEqual([refused.code, refused.line.error!.code, refused.line.error!.details], [4, "server_unresponsive", { pid: server.pid }]);
    server.signal("SIGCONT");
    assert.deepEqual(await run(root, { term: "Another" }).then(({ line }) => line.by), "server");
    assert.deepEqual(eventsWith(root, key), []);
    assert.ok(readFileSync(eventsFile(root)).subarray(0, before.length).equals(before));
  });

  for (const [when, at] of [["before", "append.before"], ["after", "publish.before"]] as const) {
    test(`CLIENT-10 the server dies in the middle of the command, ${when} its commit: the event is there once`, PATIENT, async () => {
      const root = canonical(newProject());
      const server = await serve(root, { at });
      const key = randomUUID();
      const { code, line } = await run(root, { key });
      assert.equal((await server.exited).signal, "SIGKILL");
      assert.deepEqual([code, line.by], [0, "kernel"], JSON.stringify(line));
      assert.deepEqual(eventsWith(root, key), ["glossary.updated"]);
      const events = readFileSync(eventsFile(root), "utf8").trim().split("\n").map((text) => JSON.parse(text) as { type: string });
      assert.equal(events.filter(({ type }) => type === "glossary.updated").length, 1);
    });
  }
});

// ---- the decision alone, with a lock the test holds

const owner = (program: string, token = "a"): LockOwner => ({ pid: 4242, startedAt: "", host: "here", program, hostId: "h", boot: "b", start: "s", file: "f", token });
type Book = { events: Map<string, string>; close(): void };
function command(lock: () => LockState, more: Partial<KernelCommand<string, Book>> = {}) {
  const book: Book = { events: new Map(), close() {} };
  const given: KernelCommand<string, Book> = {
    key: "k", lock, serverProgram: "keraia serve", send: () => Promise.reject(new Error("nothing may be sent")), open: () => book,
    find: ({ events }, key) => events.get(key), write: ({ events }, key) => { events.set(key, "written"); return "written"; }, ...more,
  };
  return { given, book };
}
async function refused(clock: ManualClock, made: Promise<unknown>): Promise<ClientError["problem"]> {
  let error: unknown;
  void made.catch((reason: unknown) => { error = reason; });
  await eventually(clock, "a refusal", () => error !== undefined, 50);
  assert.ok(error instanceof ClientError, String(error));
  return error.problem;
}

describe("CLIENT-10 the lock decides", () => {
  const root = scratch();
  test("CLIENT-10 another program holds the ledger: the command ends with a code and its PID, and writes nothing", async () => {
    const { given, book } = command(() => ({ state: "held", owner: owner("keraia-kernel ingest") }));
    const clock = new ManualClock();
    const { code, details } = await refused(clock, runKernelCommand(given, { root, name: "keraia-test/0", clock }));
    assert.deepEqual([code, details, book.events.size], ["locked", { pid: 4242, command: "keraia-kernel ingest" }, 0]);
  });

  for (const code of ["locked_elsewhere", "lock_unclear", "too_new"] as const) {
    test(`CLIENT-10 what the kernel refuses (${code}) ends the command, and is not tried again`, async () => {
      let opened = 0;
      const { given, book } = command(() => ({ state: code === "locked_elsewhere" ? "elsewhere" : code === "lock_unclear" ? "unclear" : "free", owner: undefined }), { open() { opened++; throw new LedgerError(code, "as the kernel says it"); } });
      await assert.rejects(runKernelCommand(given, { root, name: "keraia-test/0", clock: new ManualClock() }), { code });
      assert.deepEqual([opened, book.events.size], [1, 0]);
    });
  }

  test("CLIENT-10 a server that speaks another version of the API gets nothing, and the command says so", async () => {
    const server = new ScriptedServer();
    server.health = { api: { major: 2, minor: 0, stability: "preview" } };
    await server.listen();
    const { given, book } = command(() => ({ state: "held", owner: owner("keraia serve") }));
    const clock = new ManualClock();
    assert.equal((await refused(clock, runKernelCommand(given, { root: server.root, name: "keraia-test/0", clock }))).code, "incompatible");
    assert.equal(book.events.size, 0);
    assert.ok(server.asked.every(({ method }) => method === "GET"));
  });

  test("CLIENT-10 a refusal of the server is the end: nothing is tried behind its back", async () => {
    const server = await new ScriptedServer().listen();
    const { given, book } = command(() => ({ state: "held", owner: owner("keraia serve") }), { send: () => Promise.reject(new ClientError({ code: "invalid_request", message: "No." })) });
    const clock = new ManualClock();
    assert.deepEqual(await refused(clock, runKernelCommand(given, { root: server.root, name: "keraia-test/0", clock })), { code: "invalid_request", message: "No." });
    assert.equal(book.events.size, 0);
  });

  test("CLIENT-10 a server that stands still with the command in its hands: the refusal says that it may be recorded", async () => {
    const server = await new ScriptedServer().listen();
    server.answers.set("/v1/glossary", () => new Promise(() => {}));
    const { given } = command(() => ({ state: "held", owner: owner("keraia serve") }), { async send(client, key) {
      const made = await client.send("changeGlossary", { key });
      if (made.state === "unclear") throw new ClientError({ code: "closed", message: "Nobody could be asked." });
      return made.state;
    } });
    const clock = new ManualClock();
    const made = runKernelCommand(given, { root: server.root, name: "keraia-test/0", clock });
    await eventually(clock, "the command", () => server.count("/v1/glossary", "POST") === 1);
    // From here on it answers nothing.
    for (const path of ["/v1/health", "/v1/glossary", "/v1/project"]) server.answers.set(path, () => new Promise(() => {}));
    server.streams[0]!.raw(": the last word\n\n");
    const problem = await refused(clock, made);
    assert.deepEqual([problem.code, problem.details], ["server_unresponsive", { pid: 4242, mayBeRecorded: true }]);
  });
});

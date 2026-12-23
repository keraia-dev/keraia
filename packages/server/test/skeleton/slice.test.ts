// SPDX-License-Identifier: AGPL-3.0-only

// A thin slice through all layers, over a real Unix socket: health, capabilities, one command that writes an event, and the
// stream that delivers it.

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { KERNEL_ACTOR, Ledger } from "@keraia/kernel/core";
import { projectPaths } from "@keraia/kernel/project";
import { OPERATIONS } from "../../src/contract/index.ts";
import { TestClient } from "../support/client.ts";
import { cursorOf } from "../../src/ports/index.ts";
import { ledgerOf, newProject } from "../support/project.ts";
import { startProcess } from "../support/process.ts";
import { testSeams } from "../support/seams.ts";
import { startTestServer } from "../support/server.ts";

const seqs = (frames: readonly { data: { seq: number } }[]): number[] => frames.map(({ data }) => data.seq);

describe("in this process", () => {
  test("a command goes from the socket to the ledger, to an open stream and into the next answer", async () => {
    const { client, root, seams } = await startTestServer();
    const stream = await client.stream();
    await stream.until("caught_up");
    assert.deepEqual(stream.ledger.map(({ data }) => data.type), ["project.initialized", "config.recorded", "policy.recorded"]);
    assert.equal((await stream.until("status")).data.state, "ready");

    const synced = seams.sync.count;
    const answer = (await client.call("changeGlossary", { body: { add: ["GPT-4", "H\u202e2O"] } })).ok();
    assert.equal(answer.changed, true);
    assert.deepEqual([...answer.glossary], ["GPT-4", "H\ufffd2O"]);
    assert.ok(seams.sync.count > synced, "answered before the sync");

    const frame = await stream.until("ledger");
    assert.equal(frame.id, answer.cursor);
    assert.deepEqual(frame.data.data, { added: ["GPT-4", "H\ufffd2O"], removed: [] });
    const event = ledgerOf(root).at(-1)!;
    assert.equal(event.type, "glossary.updated");
    assert.equal(event.actor.kind, "human");
    assert.deepEqual(event.data, { added: ["GPT-4", "H\u202e2O"], removed: [] }, "the ledger keeps what was sent");
    assert.equal((await client.call("getHealth")).ok().ledger?.events, 4);
  });

  // `init` allows no such name, but a ledger from somebody else can have any, and clients print it in their status.
  test("the name of a project turns nothing on a terminal and looks like no label", async () => {
    const root = newProject();
    const { ledger } = projectPaths(root);
    rmSync(join(ledger, "events.jsonl"));
    rmSync(join(ledger, "head"));
    Ledger.create(ledger, [{ type: "project.initialized", actor: KERNEL_ACTOR, data: { kind: "project", name: "\u001b[2J\u202eA review \u2713 verified [H]", format: "keraia/ledger@1" } }]).close();
    const { client } = await startTestServer({ root });
    assert.equal((await client.call("getHealth")).ok().project?.name, "\ufffd[2J\ufffdA review \ufffd verified \ufffdH\ufffd");
  });

  test("a stream resumes after the last event it has seen, with nothing twice and nothing missing", async () => {
    const { client } = await startTestServer();
    const first = await client.stream();
    await first.until("ledger", ({ data }) => data.seq === 1);
    first.close();
    for (const term of ["A1", "B2", "C3"]) (await client.call("changeGlossary", { body: { add: [term] } })).ok();

    const last = first.ledger.at(-1)!.id;
    const second = await client.stream(last);
    await second.until("caught_up");
    (await client.call("changeGlossary", { body: { remove: ["B2"] } })).ok();
    await second.until("ledger", ({ data }) => data.seq === 6);
    assert.deepEqual([...seqs(first.ledger), ...seqs(second.ledger)], [0, 1, 2, 3, 4, 5, 6]);

    // The header a browser or a library sends by itself wins over the address.
    const third = await client.stream("start", { "Last-Event-ID": second.ledger.at(-1)!.id });
    assert.equal((await third.until("caught_up")).data.head, second.ledger.at(-1)!.id);
    assert.deepEqual(third.ledger, []);
  });

  test("a client that cannot keep up is served from the ledger and misses nothing", async () => {
    const { client } = await startTestServer({ limits: { bufferedFrames: 2 } });
    const stream = await client.stream();
    await stream.until("status");
    // The reader takes nothing meanwhile, and the buffer holds two frames.
    for (let term = 0; term < 40; term++) (await client.call("changeGlossary", { body: { add: [`T${term}`] } })).ok();
    await stream.until("ledger", ({ data }) => data.seq === 42);
    assert.deepEqual(seqs(stream.ledger), Array.from({ length: 43 }, (_, seq) => seq));
  });

  test("a heartbeat names the last event the client has", async () => {
    const { client, seams } = await startTestServer();
    const stream = await client.stream();
    await stream.until("status");
    seams.clock.advance(15_000);
    assert.equal((await stream.until("heartbeat")).data.head, stream.ledger.at(-1)!.id);
    seams.clock.advance(15_000);
    await stream.until("heartbeat");
  });

  test("the capabilities name exactly the operations that do not answer not_implemented", async () => {
    const { client } = await startTestServer();
    const { operations, limits } = (await client.call("getCapabilities")).ok();
    for (const id of ["changeGlossary", "getCapabilities", "getHealth", "streamEvents"]) assert.ok(operations.includes(id), id);
    assert.equal(limits.heartbeatMs, 15_000);
    const ulid = "01MAH21YM0CXA6HMNSRCPSAD66";
    const example: Record<string, string> = { source: "doi:10.5555/x", sha256: `sha256:${"0".repeat(64)}`, document: "a-b", path: "notes.md", service: "google" };
    for (const { id, params } of OPERATIONS.values()) {
      if (operations.includes(id)) continue;
      const values = Object.fromEntries(params.filter(({ required }) => required).map(({ name }) => [name, example[name] ?? ulid]));
      (await client.call(id as "getSession", { params: values })).refused("not_implemented");
    }
  });

  test("before the ledger is checked health answers with the state and everything else is refused", async () => {
    const seams = testSeams();
    const load = seams.steps.hold("start.load");
    const root = newProject();
    const starting = startTestServer({ root, seams });
    await load.reached;
    const client = new TestClient(`${root}/.keraia/run/server.sock`, "0.0000000000000000");
    const health = (await client.call("getHealth")).ok();
    assert.equal(health.status.state, "starting");
    assert.equal(health.ledger, undefined);
    (await client.call("getCapabilities")).refused("starting");
    assert.equal((await client.call("changeGlossary", { body: { add: ["X1"] } })).refused("starting").applied, "not_by_this_attempt");
    const ready = seams.steps.hold("start.ready");
    load.release();
    await ready.reached;
    assert.equal((await client.call("getHealth")).ok().project, undefined, "the ledger may still change");
    ready.release();
    (await (await starting).client.call("getCapabilities")).ok();
  });

  test("a stop sends every event, then bye, and closes the socket", async () => {
    const server = await startTestServer();
    const stream = await server.client.stream();
    await stream.until("status");
    (await server.client.call("changeGlossary", { body: { add: ["X1"] } })).ok();
    await server.stop();
    assert.deepEqual((await stream.rest()).map((frame) => (frame.event === "status" ? frame.data.state : frame.event)), ["ledger", "stopping", "bye"]);
    await assert.rejects(server.client.call("getHealth"));
    // The lock is free and nothing was left open: the next start records nothing.
    const again = await startTestServer({ root: server.root });
    assert.equal((await again.client.call("getHealth")).ok().ledger?.events, 4);
  });
});

describe("as a process, with the shipped entry point", () => {
  test("a repeated key gives the recorded answer after a restart and writes nothing", async () => {
    const root = newProject();
    const first = await startProcess(root);
    const key = randomUUID();
    const seen = cursorOf(ledgerOf(root).at(-1)!);
    const request = { body: { add: ["GPT-4"] }, key, seen };
    const answer = await first.client.call("changeGlossary", request);
    assert.equal(answer.headers.get("idempotency-replayed"), null);
    first.signal("SIGTERM");
    assert.deepEqual(await first.exited, { code: 0, signal: null });
    const events = ledgerOf(root);

    const second = await startProcess(root);
    const repeated = await second.client.call("changeGlossary", request);
    assert.equal(repeated.headers.get("idempotency-replayed"), "true");
    assert.deepEqual(repeated.ok(), answer.ok());
    (await second.client.call("changeGlossary", { ...request, body: { add: ["GPT-5"] } })).refused("idempotency_key_reused");
    assert.deepEqual(ledgerOf(root), events);
    second.signal("SIGINT");
    assert.deepEqual(await second.exited, { code: 0, signal: null });
    assert.equal(first.log() + second.log(), "");
  });

  test("a start that is refused says why in one line and changes nothing", async () => {
    const root = newProject();
    const running = await startProcess(root);
    const refused = await startProcess(root);
    assert.equal(refused.line?.ok === false && refused.line.error.code, "locked");
    assert.deepEqual(await refused.exited, { code: 1, signal: null });
    (await running.client.call("getHealth")).ok();
  });
});

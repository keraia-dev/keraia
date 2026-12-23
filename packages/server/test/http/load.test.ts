// SPDX-License-Identifier: AGPL-3.0-only

// More requests than places. The parts of these cases that need sessions and jobs belong to RUN and JOB.

import assert from "node:assert/strict";
import { globSync } from "node:fs";
import { test } from "node:test";
import { ERRORS, errorEntry } from "../../src/codes.ts";
import { OPERATIONS, type OperationId } from "../../src/contract/index.ts";
import { Refusal, type Routes } from "../../src/ports/index.ts";
import { ledgerOf } from "../support/project.ts";
import { type TestServer, startTestServer } from "../support/server.ts";
import { within } from "../support/wait.ts";
import { COMMANDS, EVERY_ROUTE, fakes } from "./support.ts";

const blobsOf = (root: string) => globSync(".keraia/blobs/**/*", { cwd: root, withFileTypes: true }).filter((entry) => entry.isFile()).length;

/** One request for every operation with nothing wrong in it. */
function requestFor(id: OperationId, seen: string, key: string): [method: string, path: string, headers: Record<string, string>, body?: string] {
  const example = COMMANDS.find((command) => command.id === id);
  if (example) return [example.method, example.path, { "Content-Type": "application/json", "Idempotency-Key": key, "X-Keraia-Seen": seen }, JSON.stringify(example.body)];
  const { method, path, params } = OPERATIONS.get(id)!;
  const values: Record<string, string> = { document: "a-review", source: "doi%3A10.5555%2Fx", sha256: `sha256:${"0".repeat(64)}`, key: "0123456789abcdef" };
  const query = params.some(({ required, in: place }) => place === "query" && required) ? "?path=notes.md" : id === "streamEvents" ? "?after=start" : "";
  return [method, path.replace(/\{(\w+)\}/g, (_, name: string) => values[name] ?? "01MAH21YM0CXA6HMNSRCPSAD66") + query, {}];
}

/** Queries that hold every place, and how to let them go. */
async function fill(server: TestServer, waiting: { count: number }, places: number, id: OperationId): Promise<Promise<Response>[]> {
  const [method, path, headers] = requestFor(id, "", "");
  const held = Array.from({ length: places }, () => server.client.send(method, path, headers));
  await within((async () => { while (waiting.count < places) (await server.client.call("getHealth")).ok(); })(), () => `only ${waiting.count} of ${places} arrived`);
  return held;
}

function holding() {
  const waiting = { count: 0 };
  const { promise, resolve } = Promise.withResolvers<void>();
  return { waiting, release: resolve, route: { answer: async () => { waiting.count++; await promise; return {}; } } };
}

test("HTTP-15 a request that finds no place leaves nothing behind, and the same key works later", async () => {
  const { waiting, release, route } = holding();
  const calls: OperationId[] = [];
  const server = await startTestServer({ limits: { requests: 2 }, parts: fakes({ listDocuments: route } as unknown as Routes, calls) });
  const held = await fill(server, waiting, 2, "listDocuments");
  const [events, blobs] = [ledgerOf(server.root).length, blobsOf(server.root)];
  const key = "0123456789abcdef";
  calls.length = 0;
  for (let attempt = 0; attempt < 3; attempt++) {
    const answer = await server.client.call("changeGlossary", { key, body: { add: ["A1"] } });
    const { applied, retryAfterMs } = answer.refused("overloaded");
    assert.deepEqual([answer.status, applied, retryAfterMs, answer.headers.get("retry-after")], [503, "not_by_this_attempt", 1_000, "1"]);
  }
  assert.deepEqual([ledgerOf(server.root).length, blobsOf(server.root), calls], [events, blobs, []]);
  assert.deepEqual(server.seams.log.entries, [], "a busy server is not a broken one");
  release();
  await Promise.all(held);
  const later = await server.client.call("changeGlossary", { key, body: { add: ["A1"] } });
  assert.equal(later.ok().changed, true);
  assert.equal(later.headers.get("idempotency-replayed"), null);
  assert.equal(ledgerOf(server.root).length, events + 1);
});

test("HTTP-15 every refusal that passes says when to come back, and uses up no key", async () => {
  let refusal: Refusal | undefined;
  const sendInput = { command: { decide() { if (refusal) throw refusal; return { changed: false, body: { input: "01MAH21YM0CXA6HMNSRCPSAD66", blockedBy: null } }; }, answer: () => assert.fail() } };
  const { client, root } = await startTestServer({ parts: fakes({ sendInput } as unknown as Routes) });
  const events = ledgerOf(root).length;
  const input = { params: { session: "01MAH21YM0CXA6HMNSRCPSAD66" }, key: "0123456789abcdef", body: { text: "Hello", mode: "queue" } } as const;
  const passing = (Object.keys(ERRORS) as (keyof typeof ERRORS)[]).filter((code) => "retryAfterMs" in ERRORS[code]);
  for (const code of ["overloaded", "too_many_jobs", "input_queue_full", "too_many_streams", "starting", "stopping", "command_in_progress"] as const) assert.ok(passing.includes(code), code);
  for (const code of passing) {
    refusal = new Refusal(code, errorEntry(code).details?.includes("limit") ? { limit: 2 } : undefined);
    const [method, path, headers, body] = requestFor("sendInput", "", input.key);
    const answer = await client.send(method, path, { ...headers, "X-Keraia-Seen": `0.${ledgerOf(root)[0]!.hash.slice(7, 23)}` }, body);
    const { error } = await answer.json() as { error: { code: string; retryAfterMs: number } };
    assert.deepEqual([error.code, answer.status, answer.headers.get("retry-after")], [code, ERRORS[code].status, String(Math.ceil(error.retryAfterMs / 1_000))]);
  }
  refusal = undefined;
  assert.equal((await client.call("sendInput", input)).ok().changed, false);
  assert.equal(ledgerOf(root).length, events);
});

test("HTTP-16 while every place is taken a person can still ask, decide and stop, and nobody else gets their places", async () => {
  const { waiting, release, route } = holding();
  const server = await startTestServer({ limits: { requests: 4, reservedRequests: 2 }, parts: fakes({ ...EVERY_ROUTE, listDocuments: route } as unknown as Routes) });
  const held = await fill(server, waiting, 4, "listDocuments");
  const seen = `0.${ledgerOf(server.root)[0]!.hash.slice(7, 23)}`;
  let number = 0;
  const codeOf = async (id: OperationId) => {
    const [method, path, headers, body] = requestFor(id, seen, `${id}-${String(number++).padStart(16, "0")}`);
    const response = await server.client.send(method, path, headers, body);
    return response.status < 300 ? "answered" : ((await response.json()) as { error: { code: string } }).error.code;
  };
  // More often than there are places for them, so a place that is not given back would show.
  for (let round = 0; round < 3; round++) {
    for (const { id, reserved } of OPERATIONS.values()) assert.equal(await codeOf(id as OperationId), reserved ? "answered" : "overloaded", id);
  }
  assert.deepEqual([...OPERATIONS.values()].filter(({ reserved }) => reserved).map(({ id }) => id).sort(), ["abortTurn", "answerEscalation", "cancelJob", "confirmPlan", "getCommand", "getHealth", "recordDecisions", "signRelease"]);
  assert.equal(waiting.count, 4, "the others are still held");
  release();
  await Promise.all(held);
  assert.equal(await codeOf("getProject"), "answered");
});

test("HTTP-16 health answers and both stops work even if the reserved places are taken, too", async () => {
  const { waiting, release, route } = holding();
  const server = await startTestServer({ limits: { requests: 1, reservedRequests: 1 }, parts: fakes({ ...EVERY_ROUTE, listDocuments: route, getCommand: route } as unknown as Routes) });
  const held = [...await fill(server, waiting, 1, "listDocuments"), ...await fill(server, { get count() { return waiting.count - 1; } } as typeof waiting, 1, "getCommand")];
  (await server.client.call("getCapabilities")).refused("overloaded");
  const [method, path] = requestFor("getCommand", "", "");
  assert.equal((await server.client.send(method, path)).status, 503);
  (await server.client.call("getHealth")).ok();
  const seen = `0.${ledgerOf(server.root)[0]!.hash.slice(7, 23)}`;
  const stops = [...OPERATIONS.values()].filter(({ body, errors }) => body !== null && !("overloaded" in errors)).map(({ id }) => id as OperationId);
  assert.deepEqual(stops.toSorted(), ["abortTurn", "cancelJob"], "the contract has no `overloaded` for them");
  // More often than there are places, so one that is not given back would show.
  for (const id of [...stops, ...stops]) assert.equal((await server.client.send(...requestFor(id, seen, `${id}-0123456789abcdef`))).status, 200, id);
  assert.equal((await server.client.send(method, path)).status, 503, "nobody else gets a place for it");
  release();
  await Promise.all(held);
});

test("a query that takes too long is refused and gives its place back", async () => {
  const { waiting, route } = holding();
  const { client, seams } = await startTestServer({ limits: { requests: 1, queryMs: 10_000 }, parts: fakes({ listDocuments: route } as unknown as Routes) });
  const slow = client.call("listDocuments");
  while (waiting.count === 0) (await client.call("getHealth")).ok();
  seams.clock.advance(9_999);
  (await client.call("getCapabilities")).refused("overloaded");
  seams.clock.advance(1);
  (await slow).refused("overloaded");
  (await client.call("getCapabilities")).ok();
});

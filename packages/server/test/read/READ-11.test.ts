// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { test } from "node:test";
import type { QueryOperation } from "../../src/contract/index.ts";
import { LIMITS } from "../../src/limits.ts";
import type { History, Projected } from "../../src/ports/index.ts";
import { createQueries } from "../../src/read/index.ts";
import { testSeams } from "../support/seams.ts";
import type { StepControl } from "../support/steps.ts";
import { KERNEL } from "./events.ts";
import { type Reading, mixedDocument, serve } from "./support.ts";

/** Counts how often an answer is computed. */
function counted() {
  const count = new Map<string, number>();
  return {
    of: (operation: string) => count.get(operation) ?? 0,
    routes: (own: Record<string, Projected<QueryOperation>>) => Object.fromEntries(Object.entries(own).map(([id, route]) => [id, {
      read: (...given: Parameters<typeof route.read>) => { count.set(id, (count.get(id) ?? 0) + 1); return route.read(...given); },
    }])),
  };
}

/** Everybody who comes to the step waits there until `release`. */
function gate(steps: StepControl, step: string) {
  const open = Promise.withResolvers<void>();
  let waiting = 0;
  let isOpen = false;
  const arm = (): void => steps.at(step, () => {
    if (isOpen) return undefined;
    waiting++;
    arm();
    return open.promise;
  });
  arm();
  return { get waiting() { return waiting; }, release() { isOpen = true; open.resolve(); } };
}
async function until(what: string, holds: () => boolean): Promise<void> {
  for (let i = 0; i < 2_000; i++) {
    if (holds()) return;
    await new Promise((resolve) => { setTimeout(resolve, 2); });
  }
  assert.fail(`never: ${what}`);
}
const term = (name: string) => ({ type: "glossary.updated" as const, actor: KERNEL, data: { added: [name], removed: [] } });

test("READ-11 a hundred equal requests share one computation, also with the first event after it", async () => {
  const { computed, ask, move } = alone();
  assert.equal(new Set((await Promise.all(Array.from({ length: 100 }, () => ask(1)))).map(({ body }) => JSON.stringify(body))).size, 1);
  assert.deepEqual(computed, [1]);
  move();
  await Promise.all(Array.from({ length: 100 }, () => ask(1)));
  assert.deepEqual(computed, [1, 1]);
});

test("READ-11 so it is over the socket, and what has not changed is not computed again", async () => {
  const { desk } = mixedDocument();
  const counts = counted();
  const server = await serve(desk, { routes: counts.routes });
  const ask = () => Promise.all(Array.from({ length: 40 }, () => server.client.call("listClaims")));
  const step = gate(server.seams.steps, "read.begin");
  const asked = ask();
  await until("the first one computes", () => step.waiting === 1);
  // The others are all there while it is not finished.
  await new Promise((resolve) => { setTimeout(resolve, 50); });
  step.release();
  const bodies = (await asked).map((answer) => JSON.stringify(answer.ok()));
  assert.equal(new Set(bodies).size, 1);
  assert.equal(counts.of("listClaims"), 1);
  await ask();
  assert.equal(counts.of("listClaims"), 1, "the same position: nothing to compute");
  await server.record(term("BM25"));
  await ask();
  assert.equal(counts.of("listClaims"), 2);
  (await server.client.call("listClaims", { params: { limit: 1 } })).ok();
  assert.equal(counts.of("listClaims"), 3, "another question is another computation");
});

test("READ-11 what is answered after a write contains it, although an older answer is still being made", async () => {
  const { desk } = mixedDocument();
  const server = await serve(desk);
  const old = server.seams.steps.hold("read.taken");
  const first = server.client.call("listClaims");
  await old.reached;
  const [event] = await server.record(term("BM25"));
  const second = (await server.client.call("listClaims")).ok();
  assert.equal(second.cursor.split(".")[0], String(event!.seq));
  old.release();
  assert.equal((await first).ok().cursor.split(".")[0], String(event!.seq - 1));
});

test("READ-11 four heavy reads run, sixteen wait, the next is refused, and a decision passes all of them", async () => {
  const { desk, digits, session } = mixedDocument();
  const { claim, version, hash } = desk.view.claim(digits)!.current;
  const server = await serve(desk);
  const step = gate(server.seams.steps, "read.begin");
  const heavy = Array.from({ length: LIMITS.heavyReads + LIMITS.heavyReadsWaiting }, (_, i) => server.client.call("listClaims", { params: { limit: i + 1 } }));
  await until("four are at work", () => step.waiting === LIMITS.heavyReads);
  await untilRefused(server);
  assert.equal(step.waiting, LIMITS.heavyReads);

  server.decide({ type: "human.decided", actor: { kind: "human", username: "reader" }, session, data: { decision: "sign", claim, version, on: hash } });
  // Light answers and the state of the server do not stand in that line.
  (await server.client.call("getHealth")).ok();
  step.release();
  for (const answer of await Promise.all(heavy)) answer.ok();
  const signed = (await server.client.call("getClaim", { params: { claim } })).ok();
  assert.deepEqual([signed.decision?.decision, signed.label], ["sign", "authorial"]);
});

/** The requests arrive over many connections, so the line is full a moment after they were sent. */
async function untilRefused({ client }: Reading): Promise<void> {
  for (let limit = 100; limit < 200; limit++) {
    const answer = await Promise.race([client.call("listClaims", { params: { limit } }), new Promise<undefined>((resolve) => { setTimeout(resolve, 20); })]);
    if (!answer) continue;
    assert.ok(answer.refused("overloaded").retryAfterMs! > 0);
    return;
  }
  assert.fail("no read was refused");
}

/** The queries alone, with requests that take as long as the test wants. */
function alone(limits = { heavyReads: 1, heavyReadsWaiting: 2 }) {
  const { steps, clock, log } = testSeams();
  let head = { seq: 5, hash: `sha256:${"a".repeat(64)}` as const };
  const history = { get head() { return head; }, read: (build: (state: unknown) => unknown) => build({ head }) } as unknown as History;
  const computed: number[] = [];
  const queries = createQueries({ history: () => history, clock, steps, log, life: { yields: () => false }, limits });
  const route = { read: (_: unknown, { params }: { params: { limit: number } }) => { computed.push(params.limit); return { items: [], nextPage: null, total: 0 }; } } as unknown as Projected<"listClaims">;
  return { steps, computed, ask: (limit: number, signal?: AbortSignal) => queries.run(route, "listClaims", { params: { limit } as never }, signal), move: () => { head = { seq: 6, hash: `sha256:${"b".repeat(64)}` as const }; } };
}
const later = () => new Promise<void>((resolve) => { setTimeout(resolve, 10); });

test("READ-11 a client that leaves gives its place in the line back, and its answer is never made", async () => {
  const { steps, computed, ask } = alone();
  const step = gate(steps, "read.begin");
  const first = ask(1);
  await until("the first is at work", () => step.waiting === 1);
  const [leaver, stayer] = [new AbortController(), new AbortController()];
  const left = ask(2, leaver.signal).catch((error: { code?: string }) => error.code);
  // Two ask for the same: one of them leaving takes nothing from the other.
  const shared = [ask(3, stayer.signal).catch((error: { code?: string }) => error.code), ask(3)];
  await assert.rejects(ask(4), { code: "overloaded" });
  leaver.abort();
  stayer.abort();
  await later();
  const next = ask(5);
  await later();
  step.release();
  await Promise.all([first, ...shared, next]);
  assert.equal(await left, "overloaded");
  assert.deepEqual(computed, [1, 3, 5]);
});

test("READ-11 a failure is not kept, and gives its place back", async () => {
  const { steps, computed, ask } = alone();
  steps.fail("read.begin");
  await assert.rejects(Promise.all([ask(1), ask(1)]), /injected/);
  assert.equal((await ask(1)).body.cursor.startsWith("5."), true);
  assert.deepEqual(computed, [1]);
});

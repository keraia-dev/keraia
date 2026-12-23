// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { test } from "node:test";
import type { IntegrityState } from "../../src/contract/index.ts";
import { KERNEL, answerOf, claimOf, retractionCheck } from "./events.ts";
import { ANCHOR, DENSE, Desk, type Reading, TEXT, serve } from "./support.ts";

const ARXIV = "arxiv:2004.04906";

/** A cited work about whose retraction nothing is recorded, and every view that has a line about it. */
async function cited(): Promise<{ desk: Desk; server: Reading; views: () => Promise<IntegrityState[]> }> {
  const desk = new Desk();
  const [evidence] = desk.paper({ text: TEXT, checks: { "D-RETRACT": null } });
  const { handle } = desk.line(`{q} [[${evidence} "${ANCHOR}"]]`);
  const claim = desk.view.claim(handle!)!.id;
  desk.record({ type: "queue.item_created", actor: KERNEL, session: desk.session, data: { item: desk.id(), document: "review", priority: 1, kind: "source_check", source: DENSE, claim: claimOf(desk, handle!) } });
  const server = await serve(desk);
  const { client } = server;
  return {
    desk, server,
    async views() {
      const { source } = (await client.call("getSource", { params: { source: DENSE } })).ok();
      const found = [
        (await client.call("getSource", { params: { source } })).ok(),
        ...(await client.call("listSources")).ok().items,
        ...(await client.call("getClaim", { params: { claim } })).ok().evidence.map((evidence) => evidence.source),
      ].map(({ integrity }) => integrity);
      assert.equal(found.length, 3);
      return found;
    },
  };
}
const statesOf = (views: readonly IntegrityState[]): string[] => [...new Set(views.map(({ state }) => state))];

test("READ-04 nobody has asked: unknown, without a time or a registry", async () => {
  const { views } = await cited();
  for (const view of await views()) assert.deepEqual(view, { state: "unknown", registries: [] });
});

test("READ-04 the registry answers 503, or nobody was asked although the check passed: unknown", async () => {
  const { desk, server, views } = await cited();
  await server.record(retractionCheck(desk, DENSE, { reason: "registry_unavailable", responses: [answerOf("crossref", "server_error")] }));
  for (const view of await views()) {
    assert.deepEqual([view.state, view.registries, view.reason], ["unknown", [], "registry_unavailable"]);
    assert.ok(view.checkedAt, "somebody has tried, and that is said, too");
  }
  // A pass that does not say who answered proves nothing to a reader.
  await server.record(retractionCheck(desk, DENSE, { responses: [] }));
  assert.deepEqual(statesOf(await views()), ["unknown"]);
  await server.record(retractionCheck(desk, DENSE, { responses: [answerOf("crossref", "timeout")] }));
  assert.deepEqual(statesOf(await views()), ["unknown"]);
});

test("READ-04 clean comes with the time and the registries that answered, and ends when the work gets another ID", async () => {
  const { desk, server, views } = await cited();
  const [event] = await server.record(retractionCheck(desk, DENSE, { responses: [answerOf("crossref"), answerOf("openalex", "timeout"), answerOf("retraction_watch" as never)] }));
  for (const view of await views()) assert.deepEqual(view, { state: "clean", checkedAt: event!.ts, registries: ["crossref", "retraction_watch"] });

  // The preprint of the same work turns up. Its ID was never asked about.
  await server.record({ type: "source.merged", actor: KERNEL, session: desk.session, data: { from: ARXIV, into: DENSE, reason: "published_version", responses: [] } } as never);
  assert.deepEqual(statesOf(await views()), ["unknown"]);
  await server.record(retractionCheck(desk, DENSE));
  assert.deepEqual(statesOf(await views()), ["clean"]);
});

test("READ-04 a retraction stays although a later check found no notice, and what is known of a concern is said", async () => {
  const { desk, server, views } = await cited();
  await server.record(retractionCheck(desk, DENSE, { reason: "retracted" }));
  await server.record(retractionCheck(desk, DENSE));
  assert.deepEqual(statesOf(await views()), ["retracted"]);
  await server.record(retractionCheck(desk, DENSE, { reinstated: true, flags: ["concern"] }));
  assert.deepEqual(statesOf(await views()), ["concern"]);
});

test("READ-04 `attention` lists every source that nobody has checked", async () => {
  const { desk, server } = await cited();
  const listed = async () => (await server.client.call("listSources", { params: { attention: true } })).ok().items.map(({ source }) => source);
  assert.deepEqual(await listed(), [DENSE]);
  await server.record(retractionCheck(desk, DENSE));
  assert.deepEqual(await listed(), []);
});

// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { AFTER, type ViewOperation } from "../../src/client/after.ts";
import { type Operation, OPERATIONS } from "../../src/contract/index.ts";
import contract from "../../src/contract/contract.json" with { type: "json" };
import { retractionCheck } from "../read/events.ts";
import { DENSE, mixedDocument, serve } from "../read/support.ts";
import { CLAIM, affected, claimWith, example, pathOf, scripted } from "./scripted.ts";
import { follow, seqs, upTo } from "./support.ts";

/** Queries that say nothing about the state of the project at some position: about the process, stored bytes, or the ledger itself. */
const WITHOUT = ["getBlob", "getCapabilities", "getCommand", "getFragment", "getHealth", "getJob", "listJobs", "listLedgerEvents", "listServices", "streamEvents"];

describe("CLIENT-03", () => {
  test("CLIENT-03 an event between the first answer and the stream reaches every copy that does not have it", async () => {
    const server = await scripted();
    let label = "verified";
    server.bodies.set(pathOf(CLAIM), () => claimWith(label));
    server.bodies.set("/v1/claims", () => ({ items: [claimWith(label)], page: { next: null }, total: 1 }));
    server.bodies.set("/v1/queue", () => ({ ...example("listQueue", "queue"), items: [] }));
    let begin = () => {};
    server.onStream = (stream) => {
      // After the client has asked for its first position, and before it follows.
      server.record("handle.issued", { handle: "q:00008", kind: "search" });
      server.hello(stream);
      begin = () => { server.history(stream); server.caughtUp(stream); };
    };
    const position = server.ledger.length;
    const seen = follow(server.root);
    const { client } = seen;
    const claim = client.view("getClaim", { claim: CLAIM });
    await seen.until("the first answer", () => claim.body !== undefined && server.streams.length === 1);
    assert.equal(claim.body!.label, "verified");
    assert.ok(claim.isOutdated, "nothing is certain before the stream has reached the present");

    label = "rejected";
    server.record("audit.completed", { audit: "a" });
    const claims = client.view("listClaims");
    await seen.until("the second answer", () => claims.body !== undefined);
    server.record("handle.issued", { handle: "q:00009", kind: "search" });
    const queue = client.view("listQueue");
    await seen.until("the third answer", () => queue.body !== undefined);
    begin();
    await seen.live();
    await seen.until("every copy", () => [claim, claims, queue].every((view) => !view.isOutdated));
    assert.deepEqual([claim.body!.label, claims.body!.items[0]!.label, client.label(CLAIM)!.label], ["rejected", "rejected", "rejected"]);
    assert.deepEqual(seqs(seen), upTo(server.ledger.length - 1, position), "the stream begins behind the lowest position this client holds");
  });

  test("CLIENT-03 an event that a copy has in it already does not make it out of date", async () => {
    const server = await scripted();
    server.bodies.set(pathOf(CLAIM), () => claimWith("rejected"));
    const seen = follow(server.root);
    await seen.live();
    const stream = server.streams[0]!;
    // Recorded and answered from, but its frame is still on its way.
    stream.isLive = false;
    const id = server.record("check.recorded", { code: "D-RETRACT", verdict: "fail" });
    const claim = seen.client.view("getClaim", { claim: CLAIM });
    await seen.until("the claim", () => claim.body?.cursor === id);
    stream.send("ledger", { ...server.ledger.at(-1)!.data, affected: affected("rejected") }, id);
    await seen.until("the event", () => seen.client.cursor === id);
    assert.equal(claim.isOutdated, false);
    assert.equal(server.count(pathOf(CLAIM)), 1);
  });

  test("CLIENT-03 the server: a source is retracted between the answer and the stream", async () => {
    const { desk, paraphrase, idOf } = mixedDocument();
    const claimId = idOf(paraphrase);
    const server = await serve(desk);
    const replay = server.seams.steps.hold("stream.replay");
    const seen = follow(server.root);
    const claim = seen.client.view("getClaim", { claim: claimId });
    await seen.until("the claim", () => claim.body !== undefined);
    assert.equal(claim.body!.label, "verified");
    await server.record(retractionCheck(desk, DENSE, { reason: "retracted" }));
    replay.release();
    await seen.until("the claim again", () => !claim.isOutdated);
    assert.deepEqual([claim.body!.label, seen.client.label(claimId)!.label], ["rejected", "rejected"]);
  });

  test("CLIENT-03 every answer with the state of the project names its position, and there is no way to begin `now`", () => {
    const { schemas } = contract as unknown as { schemas: Record<string, { required?: string[]; allOf?: { $ref?: string; required?: string[] }[] }> };
    const required = (name: string): string[] => {
      const { required: own = [], allOf = [] } = schemas[name]!;
      return [...own, ...allOf.flatMap((part) => part.$ref ? required(part.$ref.split("/").at(-1)!) : part.required ?? [])];
    };
    const queries = [...OPERATIONS.values()].filter(({ method }: Operation) => method === "GET");
    const without = queries.filter(({ ok }) => !ok.schema || !required(ok.schema).includes("cursor")).map(({ id }) => id as string);
    assert.deepEqual(without.toSorted(), WITHOUT);
    // The library keeps no copy of any other query, so none of its copies is without a position.
    const views = new Set<ViewOperation>(Object.values(AFTER).flat());
    for (const view of views) assert.ok(!WITHOUT.includes(view), view);
    assert.deepEqual(OPERATIONS.get("streamEvents")!.params.map(({ name, schema }) => [name, schema]), [["after", { oneOf: [{ $ref: "Cursor" }, { const: "start" }] }]]);
  });
});

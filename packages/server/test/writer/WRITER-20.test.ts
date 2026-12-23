// SPDX-License-Identifier: AGPL-3.0-only

// Mutations: positions or replay by time or ID; a refusal of an event that is older than the last one; a warning that the
// first event with a wrong time takes back. That a cached answer from the future counts as expired is in the tests of
// the kernel's net/cache.ts.

import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { retractClaim, reviseClaim } from "@keraia/kernel/document";
import { MODEL } from "../../../kernel/test/document/support/desk.ts";
import { cursorOf } from "../../src/ports/index.ts";
import { WATCH_MS } from "../../src/life/index.ts";
import { ledgerOf } from "../support/project.ts";
import { testSeams } from "../support/seams.ts";
import { assertReplay, copyOf, projectWithClaims, rejectAll, withCore } from "./support.ts";

const DAY = 24 * 60 * 60 * 1_000;

describe("WRITER-20 the wall clock jumps", () => {
  test("WRITER-20 with jumps of a day and a year between events the ledger says the same as without, times aside", async () => {
    const project = projectWithClaims(3);
    const { session, evidence, claims } = project;
    /** The same work on a copy, with a jump before each command. */
    const work = async (jumps: readonly number[]) => {
      const root = copyOf(project.root);
      const known = ledgerOf(root).length;
      const server = await withCore({ root });
      const { client, core, seams, records } = server;
      const steps: (() => Promise<unknown>)[] = [
        async () => (await client.call("sendInput", { params: { session }, body: { text: "Go on.", mode: "queue" } })).ok(),
        () => core.journal.record((tx) => { reviseClaim(tx.kernel, { session, actor: MODEL, claim: claims[0]!.handle, body: `Dense retrieval is better [[${evidence}]].` }); }),
        async () => (await client.call("recordDecisions", { body: rejectAll({ ...project, claims: claims.slice(1, 2) }) })).ok(),
        () => core.journal.record((tx) => { retractClaim(tx.kernel, { session, actor: MODEL, claim: claims[2]!.handle }); }),
        async () => (await client.call("sendInput", { params: { session }, body: { text: "And now?", mode: "queue" } })).ok(),
      ];
      const stream = await client.stream(cursorOf(records.history.head));
      for (const [index, step] of steps.entries()) {
        seams.clock.jump(jumps[index]!);
        await step();
      }
      const events = ledgerOf(root).slice(known);
      await stream.until("ledger", ({ data }) => data.seq === events.at(-1)!.seq);
      assert.deepEqual(stream.ledger.map(({ data }) => data.seq), events.map(({ seq }) => seq));
      await assertReplay(root, server);
      // Every position can be asked for, also those that lie "before" others in time.
      for (const event of events) assert.equal(records.history.after(event.seq - 1, 1)[0]!.id, event.id);
      await server.stop();
      const next = await withCore({ root });
      assert.deepEqual(next.records.history.head, records.history.head);
      const times = events.map(({ ts }) => Date.parse(ts));
      return { times, said: events.map(({ seq, type, data }) => [seq, type, withoutIds(data)]) };
    };

    const [calm, wild] = [await work([0, 0, 0, 0, 0]), await work([DAY, -2 * DAY, 365 * DAY, -365 * DAY, -DAY])];
    assert.deepEqual(wild.said, calm.said);
    assert.ok(wild.times.some((time, index) => index > 0 && time < wild.times[index - 1]!), "time did run backwards");
  });

  test("WRITER-20 health warns as long as the clock shows a time before the last event, also at a start, and also after something was recorded with the wrong time", async () => {
    const { root } = projectWithClaims(1);
    /** The project was made with the clock of this machine. */
    const seamsAt = (from: number) => { const seams = testSeams(`clock ${from}`); seams.clock.jump(Date.now() + from - seams.clock.now()); return seams; };
    const first = await withCore({ root, seams: seamsAt(0) });
    const warned = async ({ client }: Pick<typeof first, "client">) => (await client.call("getHealth")).ok().status.warnings.some(({ code }) => code === "clock_behind");
    const look = async (jump: number) => { first.seams.clock.jump(jump); first.seams.clock.advance(WATCH_MS); return await warned(first); };
    (await first.client.call("changeGlossary", { body: { add: ["BM25"] } })).ok();
    assert.equal(await warned(first), false);
    assert.equal(await look(-WATCH_MS - 500), false, "half a second is what a synchronisation takes back");
    assert.equal(await look(-DAY), true);
    (await first.client.call("changeGlossary", { body: { add: ["DPR"] } })).ok();
    assert.equal(await look(0), true, "what was recorded now has a wrong time, and that is what the warning is about");
    assert.equal(await look(DAY), false);
    (await first.client.call("changeGlossary", { body: { add: ["MRR"] } })).ok();
    await first.stop();

    const second = await withCore({ root, seams: seamsAt(-DAY) });
    assert.equal(await warned(second), true);
  });

  test("WRITER-20 the warning ends when the clock is right again, also after something was recorded with a time in the future", async () => {
    const seams = testSeams("right again");
    const { root } = projectWithClaims(1);
    seams.clock.jump(Date.now() - seams.clock.now());
    const { client } = await withCore({ root, seams });
    const look = async (jump: number) => {
      seams.clock.jump(jump);
      seams.clock.advance(WATCH_MS);
      return (await client.call("getHealth")).ok().status.warnings.some(({ code }) => code === "clock_behind");
    };
    const record = async (term: string) => { (await client.call("changeGlossary", { body: { add: [term] } })).ok(); };
    assert.equal(await look(365 * DAY), false);
    await record("BM25");
    assert.equal(await look(-365 * DAY), false, "the clock agrees with everything but the event that it had wrong");
    await record("DPR");
    assert.equal(await look(0), false);

    // The file as it was loaded is much older than this, so only the events of this server show it.
    seams.clock.advance(60 * WATCH_MS);
    await record("MRR");
    assert.equal(await look(-30 * WATCH_MS), true);
    assert.equal(await look(30 * WATCH_MS), false);
  });
});

/** New IDs contain the time, and salted hashes are never the same twice. */
const withoutIds = (data: unknown): unknown => JSON.parse(JSON.stringify(data).replaceAll(/"(?:01[0-9A-HJKMNP-TV-Z]{24}|sha256:[0-9a-f]{64})"/g, '"-"').replaceAll(/"[ceqs]:[0-9a-z]{5}"/g, '"handle"'));

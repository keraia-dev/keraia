// SPDX-License-Identifier: AGPL-3.0-only

// Many clients of the library on one real server: more than it has places for, some of which stop reading or come back
// with whatever cursor they have.

import assert from "node:assert/strict";
import { test } from "node:test";
import { LIMITS } from "../../src/limits.ts";
import { eventually, follow, seqs, upTo } from "../client/support.ts";
import { KERNEL } from "../read/events.ts";
import { Desk, serve } from "../read/support.ts";
import { ManualClock } from "../support/seams.ts";

const { streams } = LIMITS.published;

test("STREAM-22 a hundred clients at once: as many as have a place are live, each of the others gets one, and nobody misses an event", { timeout: 240_000 }, async () => {
  const desk = new Desk();
  const server = await serve(desk);
  const clock = new ManualClock();
  const all = Array.from({ length: 100 }, () => follow(server.root, { clock, after: "start" }));
  const once = new Set<(typeof all)[number]>();
  const live = () => all.filter(({ client }) => client.phase === "live");
  const note = async (n: number) => server.record({ type: "handle.issued", actor: KERNEL, session: desk.session, data: { handle: `q:${String(n).padStart(5, "0")}` as "q:00000", document: "review", target: { kind: "search", trace: desk.id() } } });

  let round = 0;
  while (once.size < all.length) {
    const waiting = all.filter(({ client }) => client.phase !== "closed").length;
    await eventually(clock, () => `${live().length} live of ${waiting}, ${once.size} were`, () => live().length === Math.min(streams, waiting), 10);
    await note(round++);
    // The others knock, and still everybody else is answered.
    (await server.client.call("getProject")).ok();
    const { seq } = server.records.history.head;
    const present = live();
    await eventually(clock, "every live client has the last event", () => present.every((one) => seqs(one).length === seq + 1), 10);
    for (const one of present) {
      assert.deepEqual(seqs(one), upTo(seq));
      assert.deepEqual(one.phases.filter((phase) => phase === "behind" || phase === "failed"), []);
      once.add(one);
      one.client.close();
    }
  }
  assert.equal(round, Math.ceil(all.length / streams));
  assert.deepEqual(server.seams.log.entries.filter(({ level }) => level === "error"), []);
});

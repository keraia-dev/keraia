// SPDX-License-Identifier: AGPL-3.0-only

// A stop is the one command that has to work when nothing can be written. LIFE-06 has the whole; here is the part of CMD.

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { KERNEL_ACTOR } from "@keraia/kernel/core";
import { projectPaths } from "@keraia/kernel/project";
import type { Core, Routes } from "../../src/ports/index.ts";
import { ledgerOf } from "../support/project.ts";
import { EXAMPLES, claimRoutes, decision, projectWithClaim, serve } from "./support.ts";

const abort = EXAMPLES.find(({ operation }) => operation === "abortTurn")!;

/** A server with a stop as RUN will write it, on a session of its own, and how often it took effect. */
async function withStop() {
  const project = projectWithClaim();
  const done = { stops: 0 };
  const routes = (core: Core): Routes => ({
    ...claimRoutes(core),
    abortTurn: {
      command: {
        evenReadOnly: true,
        prepare: () => Promise.resolve(),
        decide(tx, { params }) {
          if (core.life.status.state !== "read_only") return tx.append({ type: "session.paused", actor: KERNEL_ACTOR, session: params.session, data: { reason: "user" } });
          done.stops++;
          return { changed: done.stops === 1, body: abort.answer as never };
        },
        answer: () => abort.answer as never,
        committed: () => { done.stops++; },
      },
    },
  });
  const server = await serve(routes, { root: project.root });
  const stop = (key = randomUUID()) => server.client.call("abortTurn", { key, params: { session: project.session }, body: abort.body });
  return { ...server, project, stop, done, events: () => ledgerOf(project.root).length };
}

describe("a stop when nothing can be written", () => {
  // Mutation: the state is looked at only once, before `prepare`.
  test("works although the server became read_only while the command was on its way", async () => {
    const { seams, core, stop, done, events } = await withStop();
    const before = events();
    const hold = seams.steps.hold("command.validated");
    const answer = stop();
    await hold.reached;
    void core.life.degrade("storage_full");
    hold.release();
    const { changed, recorded } = (await answer).ok();
    assert.deepEqual([changed, recorded, done.stops, events()], [true, false, 1, before]);
  });

  // Mutation: what the commit throws is the answer.
  test("works although it is the first to find out", async () => {
    const { seams, root, stop, done } = await withStop();
    // Somebody else writes into the ledger, and the commit notices it.
    seams.steps.at("append.before", () => appendFileSync(join(projectPaths(root).ledger, "events.jsonl"), "\n"));
    const { changed, recorded } = (await stop()).ok();
    assert.deepEqual([changed, recorded, done.stops], [true, false, 1]);
  });

  // Mutation: the handler is asked once more, takes the server for one that can write, and fails.
  test("is told that the server stops, if nothing can be written any more while it does", async () => {
    const { life, seams, root, stop, done } = await withStop();
    const [validated, jobs] = [seams.steps.hold("command.validated"), seams.steps.hold("stop.jobs")];
    const answer = stop();
    await validated.reached;
    const stopped = life.stop("stopping");
    await jobs.reached;
    appendFileSync(join(projectPaths(root).ledger, "events.jsonl"), "\n");
    validated.release();
    (await answer).refused("stopping");
    assert.equal(done.stops, 0);
    jobs.release();
    await stopped;
  });

  // Mutation: the answer is not remembered.
  test("is done once for a key, and its answer repeated", async () => {
    const { client, core, stop, done } = await withStop();
    await core.life.degrade("storage_full");
    const key = randomUUID();
    const first = (await stop(key)).ok();
    const second = await stop(key);
    assert.deepEqual([second.headers.get("idempotency-replayed"), second.ok(), done.stops], ["true", first, 1]);
    assert.deepEqual((await client.call("getCommand", { params: { key } })).ok(), { state: "unknown" });
  });

  // Mutation: the same as for the first test.
  test("does not open the door for other commands: one that was on its way is refused", async () => {
    const { client, seams, core, project, events } = await withStop();
    const before = events();
    const hold = seams.steps.hold("command.validated");
    const command = client.call("recordDecisions", { body: decision("reject", project, 1) });
    await hold.reached;
    void core.life.degrade("storage_full");
    hold.release();
    (await command).refused("read_only");
    assert.equal(events(), before);
  });
});

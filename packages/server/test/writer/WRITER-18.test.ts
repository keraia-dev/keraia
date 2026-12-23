// SPDX-License-Identifier: AGPL-3.0-only

// Mutations: a commit that waits for the work of others; a queue without an end. HTTP-15 has the places for queries.

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { describe, test } from "node:test";
import { KERNEL_ACTOR } from "@keraia/kernel/core";
import type { NewEvent } from "@keraia/schema";
import type { Core } from "../../src/ports/index.ts";
import { eventsOf } from "../commands/support.ts";
import { ledgerOf } from "../support/project.ts";
import { within } from "../support/wait.ts";
import { modules, sendInput } from "./modules.ts";
import { bytesOf, projectWithClaims, rejectAll, withCore } from "./support.ts";

/** The commands of ./modules.ts with a `prepare` that waits for the test, as for a model or a large file. */
function slowly() {
  const waiting = { count: 0 };
  const { promise, resolve } = Promise.withResolvers<void>();
  const sessions = (core: Core) => {
    const handler = sendInput(core);
    return { routes: { sendInput: { command: { ...handler, async prepare(...args: Parameters<NonNullable<typeof handler.prepare>>) { waiting.count++; await promise; return handler.prepare!(...args); } } } } };
  };
  return { waiting, release: resolve, parts: { modules: { ...modules, sessions } } };
}

describe("WRITER-18 slow work and a full queue in front of the writer", () => {
  test("WRITER-18 a decision commits while others prepare, and between two batches of a long job, never inside one", async () => {
    const project = projectWithClaims(3);
    const { root, session } = project;
    const slow = slowly();
    const { client, core } = await withCore({ root, parts: slow.parts });
    const input = client.call("sendInput", { params: { session }, body: { text: "Go on.", mode: "queue" } });
    await within((async () => { while (slow.waiting.count === 0) await core.clock.turn(); })(), () => "the message did not arrive");

    // An audit without an end: results in batches of 4, with the answer of a model before each.
    const known = ledgerOf(root).length;
    let [batches, answered] = [0, false];
    const audit = (async () => {
      for (let batch = 0; !answered; batch++) {
        await core.clock.turn();
        await core.journal.record((tx) => tx.append(...Array.from({ length: 4 }, (_, index): NewEvent => ({ type: "glossary.updated", actor: KERNEL_ACTOR, data: { added: [`${batch}-${index}`], removed: [] } }))));
        batches++;
      }
    })();
    await within((async () => { while (batches < 3) await core.clock.turn(); })(), () => "the audit did not begin");
    const key = randomUUID();
    (await client.call("recordDecisions", { body: rejectAll(project), key })).ok();
    answered = true;
    assert.equal(eventsOf(root, key).length, 3);
    await audit;
    const after = ledgerOf(root).slice(known);
    for (let at = 0; at < after.length; at += after[at]!.command!.count) {
      const { key: first, count } = after[at]!.command!;
      assert.deepEqual(after.slice(at, at + count).map(({ command }) => [command!.key, command!.index]), Array.from({ length: count }, (_, index) => [first, index]));
    }
    slow.release();
    (await input).ok();
  });

  test("WRITER-18 with eight commands at work the ninth is refused at once with nothing written, and its key works later", async () => {
    const { root, session } = projectWithClaims(1);
    const slow = slowly();
    const { client, core, seams } = await withCore({ root, parts: slow.parts, limits: { requests: 8 } });
    const send = (key: string) => client.call("sendInput", { params: { session }, body: { text: "Go on.", mode: "queue" }, key });
    const accepted = Array.from({ length: 8 }, () => randomUUID());
    const answers = accepted.map(send);
    await within((async () => { while (slow.waiting.count < 8) await core.clock.turn(); })(), () => `${slow.waiting.count} of 8 arrived`);
    const [bytes, ninth, passed] = [bytesOf(root), randomUUID(), seams.steps.passed.length];
    const refused = await send(ninth);
    const { applied, retryAfterMs } = refused.refused("overloaded");
    assert.deepEqual([refused.status, applied, retryAfterMs, refused.headers.get("retry-after")], [503, "not_by_this_attempt", 1_000, "1"]);
    assert.deepEqual([bytesOf(root), seams.steps.passed.length], [bytes, passed]);
    slow.release();
    for (const answer of await Promise.all(answers)) answer.ok();
    for (const key of accepted) assert.equal(eventsOf(root, key).length, 2, "accepted and then dropped");
    assert.equal((await send(ninth)).headers.get("idempotency-replayed"), null);
    assert.equal(eventsOf(root, ninth).length, 2);
  });
});

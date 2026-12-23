// SPDX-License-Identifier: AGPL-3.0-only

// With the synchronous append nothing runs between write and sync, so B cannot be judged against an event that may
// still be lost. When commits are batched, these tests decide whether the two positions of the writer are kept apart.
// Mutation: an append that syncs later and answers at once.

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { type ClaimProject, decision, eventsOf, headOf, projectWithClaim } from "../commands/support.ts";
import { eventually } from "../life/support.ts";
import { TestClient } from "../support/client.ts";
import { ledgerOf } from "../support/project.ts";
import { PATIENT, inChild, scratch, withCore } from "./support.ts";

/** What B may send about the claim that A is deciding. */
const second = (project: ClaimProject) => ({
  "the opposite": { body: decision("sign", project, 1) },
  "the same": { body: decision("reject", project, 1) },
});

describe("WRITER-03 a refusal shows an event that is not durable yet", () => {
  for (const what of ["the opposite", "the same"] as const) {
    test(`WRITER-03 whoever sends ${what} hears nothing before the first decision is on the disk`, PATIENT, async () => {
      const project = projectWithClaim();
      const { root } = project;
      const release = join(scratch(), "release");
      const server = await inChild(root, { at: ["append.before", "sync.before"], until: release });
      const [seen, known, order] = [headOf(root), ledgerOf(root).length, [] as string[]];
      const a = server.client.call("recordDecisions", { body: decision("reject", project, 1), key: randomUUID(), seen }).finally(() => order.push("a"));
      await eventually("the sync has begun", () => existsSync(`${release}.reached`));
      const [b, c] = [server.client, server.client];
      const others = [b.call("recordDecisions", { ...second(project)[what], seen }).finally(() => order.push("b")), c.call("getHealth").finally(() => order.push("c"))] as const;
      await new Promise((resolve) => { setTimeout(resolve, 300); });
      assert.deepEqual(order, [], "somebody was answered while the first decision could still be lost");
      writeFileSync(release, "");
      (await a).ok();
      await Promise.all(others);
      assert.ok((await others[1]).ok().ledger!.events > known);
    });
  }

  test("WRITER-03 if the sync fails, nobody learns what was decided", PATIENT, async () => {
    const project = projectWithClaim();
    const { root } = project;
    const { client, seams, socket } = await withCore({ root });
    const seen = headOf(root);
    const key = randomUUID();
    seams.sync.failNext();
    const texts: string[] = [];
    const say = (error: object) => { texts.push(JSON.stringify(error)); };
    say((await client.call("recordDecisions", { body: decision("reject", project, 1), key, seen })).refused("outcome_unknown"));
    const [lost] = eventsOf(root, key);
    assert.ok(lost, "the line is in the file, and may be gone after a power cut");
    const other = new TestClient(socket, seen);
    for (const request of Object.values(second(project))) say((await other.call("recordDecisions", request)).refused("read_only"));
    texts.push(await (await other.send("GET", "/v1/health")).text(), await (await other.send("GET", `/v1/commands/${key}`)).text());
    const stream = await other.stream("start");
    await stream.until("caught_up");
    texts.push(JSON.stringify(stream.frames));
    for (const text of texts) for (const secret of [lost.id, lost.hash.slice(7, 23), "reject"]) assert.ok(!text.includes(secret), `${secret} in ${text.slice(0, 300)}`);
  });
});

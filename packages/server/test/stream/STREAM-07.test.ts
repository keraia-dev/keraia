// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { test } from "node:test";
import { startTestServer } from "../support/server.ts";
import { ScriptedLedger, at, bench, note, seqs, upTo } from "./bench.ts";
import { copyOf } from "../writer/support.ts";
import { newProject } from "../support/project.ts";

/** The ledger as far as `seq`, and another history behind it. */
function fork(from: ScriptedLedger, seq: number, more: number): ScriptedLedger {
  const forked = new ScriptedLedger(from.events.slice(0, seq + 1));
  if (more > 0) forked.write(...upTo(more - 1).map((n) => note(50_000 + n)));
  return forked;
}

const TRIGGERS: Record<string, [keep: number, more: number]> = {
  "a backup that stands where it was": [48, 0],
  "a backup that has grown past the cursor": [48, 13],
  "a power cut that took the last event": [49, 0],
  "the last event replaced by another": [49, 1],
  "a copy that went its own way long ago": [20, 100],
  "a new project in the same folder": [-1, 60],
};
for (const [what, [keep, more]] of Object.entries(TRIGGERS)) {
  test(`STREAM-07 a cursor from another history is refused before any frame: ${what}`, async () => {
    const { ledger } = bench();
    ledger.write(...upTo(48).map((n) => note(n)));
    const cursor = at(ledger, 50);
    const restored = fork(ledger, keep, more);
    const { open, respond } = bench({ ledger: restored });
    assert.throws(() => respond(cursor), { code: "history_diverged", details: { head: at(restored, restored.events.length - 1) } });
    assert.throws(() => respond("start", { header: cursor }), { code: "history_diverged" });
    if (keep < 0) return;
    // The last event that both have is a good place to go on from.
    const reader = open(at(ledger, keep));
    await reader.until("caught_up");
    assert.deepEqual(seqs(reader.frames), upTo(keep + more, keep + 1));
  });
}

test("STREAM-07 the server says so, with its own head, for a folder that was restored from a backup", async () => {
  const root = newProject();
  const first = await startTestServer({ root });
  (await first.client.call("changeGlossary", { body: { add: ["T0"] } })).ok();
  const early = await first.client.stream();
  await early.until("caught_up");
  await first.stop().catch(() => {});
  const backup = copyOf(root);
  const restarted = await startTestServer({ root });
  for (const term of ["T1", "T2"]) (await restarted.client.call("changeGlossary", { body: { add: [term] } })).ok();
  const reader = await restarted.client.stream();
  await reader.until("caught_up");
  const last = reader.ledger.at(-1)!.id;

  const restored = await startTestServer({ root: backup });
  for (const grown of [false, true]) {
    if (grown) for (const term of ["U1", "U2", "U3"]) (await restored.client.call("changeGlossary", { body: { add: [term] } })).ok();
    const response = await restored.client.send("GET", `/v1/events?after=${last}`);
    assert.equal(response.status, 409);
    const { error } = await response.json() as { error: { code: string; details: { head: string } } };
    const health = (await restored.client.call("getHealth")).ok();
    assert.deepEqual([error.code, Number(error.details.head.split(".")[0])], ["history_diverged", health.ledger!.events - 1]);
  }
  const again = await restored.client.stream(early.ledger.at(-1)!.id);
  await again.until("caught_up");
  assert.equal(again.ledger.length, 3);
});

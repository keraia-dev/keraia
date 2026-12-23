// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { KERNEL_ACTOR, Ledger } from "@keraia/kernel/core";
import { knowLedger, ledgerOf, newProject } from "../support/project.ts";
import { type KillAt, startProcess } from "../support/process.ts";
import { RawClient } from "../support/raw.ts";
import { startTestServer } from "../support/server.ts";
import type { StreamReader } from "../support/stream.ts";
import { seqs, upTo } from "./bench.ts";

const PATIENT = { timeout: 60_000 };

/** Everything up to the death of the server, however the connection ends then. */
async function untilDeath(reader: StreamReader): Promise<void> {
  try {
    await reader.rest();
  } catch (error) {
    // Bun reports a connection that broke as an error; a frame that breaks the contract is another one.
    if (error instanceof assert.AssertionError && !/inside a frame/.test(error.message)) throw error;
  }
}

const DEATHS: Record<string, KillAt> = {
  "before the event is written": { step: "append.before" },
  "after the sync, before anybody is told": { step: "publish.before" },
  "after the feed was told, before it has sent anything": { step: "publish.after" },
  "in the middle of ten commands": { step: "publish.after", after: 5 },
};
for (const [when, killAt] of Object.entries(DEATHS)) {
  test(`STREAM-01 the process dies ${when}: both clients get every recorded event once`, PATIENT, async () => {
    const root = newProject();
    const first = await startProcess(root, killAt);
    const { client } = first;
    const [a, b] = [await client.stream(), await client.stream()];
    for (const reader of [a, b]) await reader.until("status");
    const dying = Promise.all([untilDeath(a), untilDeath(b)]);
    for (let command = 0; command < 10; command++) {
      try {
        await client.call("changeGlossary", { body: { add: [`T${command}`] } });
      } catch {
        break;
      }
    }
    assert.equal((await first.exited).signal, "SIGKILL");
    await dying;

    // While no server runs, the command line writes one more.
    const ledger = Ledger.open(join(root, ".keraia/ledger"));
    ledger.append([{ type: "glossary.updated", actor: KERNEL_ACTOR, data: { added: ["offline"], removed: [] } }]);
    ledger.close();
    knowLedger(root);

    const second = await startProcess(root);
    const recorded = upTo(ledgerOf(root).length - 1);
    for (const reader of [a, b]) {
      const again = await second.client.stream(reader.ledger.at(-1)!.id);
      await again.until("caught_up");
      assert.deepEqual([...seqs(reader.frames), ...seqs(again.frames)], recorded);
      again.close();
    }
    second.signal("SIGTERM");
    await second.exited;
  });
}

test("STREAM-01 a connection that ends inside a frame loses nothing: the client goes on behind the last whole one", async () => {
  const { client, root, stop } = await startTestServer();
  for (let count = 0; count < 3; count++) (await client.call("changeGlossary", { body: { add: Array.from({ length: 60 }, (_, n) => `Term${count}x${n}${"y".repeat(80)}`) } })).ok();
  const raw = await RawClient.open(client.socket);
  raw.send("GET /v1/events?after=start HTTP/1.1\r\nHost: localhost\r\nX-Keraia-Client: keraia-test/0\r\n\r\n");
  const text = await raw.readTo("Term1x20");
  raw.destroy();
  // The last blank line ends the last frame that counts.
  const whole = text.slice(0, text.lastIndexOf("\n\n"));
  const last = /^id: (.+)$/m.exec(whole.slice(whole.lastIndexOf("event: ledger")))![1]!;
  assert.equal(last.split(".")[0], "3");
  const again = await client.stream(last);
  await again.until("caught_up");
  assert.deepEqual(seqs(again.frames), upTo(ledgerOf(root).length - 1, 4));
  const stopped = stop();
  await again.rest();
  await stopped;
});

// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { cpSync } from "node:fs";
import { describe, test } from "node:test";
import { ledgerOf, newProject } from "../support/project.ts";
import { startTestServer } from "../support/server.ts";
import { modules, requested, started } from "./modules.ts";
import { PATIENT, inScenario, recoveriesOf, typesOf } from "./support.ts";

const SESSION = "01MAH21YM0CXA6HMNSRCPSAD66";
const CALLS = ["1", "2", "3", "4"].map((digit) => `01MAH21YM0CXA6HMNSRCPSAD${digit}0`);

describe("LIFE-05 the server dies during recovery, or again and again", () => {
  /** A ledger in which a session and four calls have no end. */
  async function interrupted(): Promise<string> {
    const root = newProject();
    const { commands: { journal }, stop } = await startTestServer({ root, parts: { modules } });
    // Only now: what is there at the start, the recovery of this very start would close.
    await journal.record((tx) => tx.append(started(tx, SESSION), ...CALLS.map((call) => requested(SESSION, call))));
    await stop();
    assert.deepEqual(typesOf(ledgerOf(root)).slice(-5), ["session.started", ...CALLS.map(() => "model.requested")]);
    return root;
  }

  test("LIFE-05 wherever a recovery is killed, the next one appends only what is missing", PATIENT, async () => {
    const template = await interrupted();
    // Three commands: the settings, which need no event, then the ends of the calls, then the pause of the session.
    const deaths = [...[0, 1, 2].map((passing) => `commit.enter@${passing}`), ...["sync.before", "sync.after", "publish.after"].flatMap((step) => [`${step}@0`, `${step}@1`])];
    for (const death of deaths) {
      const root = newProject();
      cpSync(template, root, { recursive: true });
      const killed = await inScenario(root, "recovery", death);
      assert.deepEqual([killed.line, (await killed.exited).signal], [undefined, "SIGKILL"], death);
      const server = await inScenario(root, "recovery");
      assert.equal(server.line?.ok, true, death);
      const events = ledgerOf(root);
      assert.deepEqual(events.flatMap((event) => (event.type === "model.responded" ? [event.data.call] : [])).toSorted(), CALLS, death);
      assert.equal(typesOf(events).filter((type) => type === "session.paused").length, 1, death);
      assert.equal(recoveriesOf(events), 1, death);
      server.signal("SIGKILL");
    }
  });
});

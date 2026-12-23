// SPDX-License-Identifier: AGPL-3.0-only

// The slices themselves, and that health answers between them, are in ../writer/load.test.ts.

import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { Ledger } from "@keraia/kernel/core";
import { LIMITS } from "../../src/limits.ts";
import type { Site } from "../../src/ports/index.ts";
import { acquire } from "../../src/writer/index.ts";
import { TestClient } from "../support/client.ts";
import { knowLedger, newProject } from "../support/project.ts";
import { testSeams } from "../support/seams.ts";
import { PATIENT, begin, canonical, eventsFile, launch, refusal, runFile } from "./support.ts";

const EVENTS = 20_000;
const SLICE = 500;

function largeProject(events = EVENTS): string {
  const root = canonical(newProject());
  const ledger = Ledger.open(join(root, ".keraia/ledger"));
  ledger.append(Array.from({ length: events - 1 }, (_, i) => ({ type: "glossary.updated", actor: { kind: "kernel", version: "0.0.0" }, data: { added: [`term ${i}`], removed: [] } })));
  ledger.close();
  knowLedger(root);
  return root;
}

describe("START-02 a large ledger is checked with visible progress", () => {
  test("START-02 no slice has more than 500 events, and each is followed by a pause", async () => {
    const root = largeProject();
    const held = acquire({ root } as Site, { ...testSeams(), limits: LIMITS });
    const progress: number[] = [0];
    let pauses = 0;
    const timer = setInterval(() => { pauses++; }, 0);
    let expected = 0;
    await held.load((done, total) => { progress.push(done); expected = total; });
    clearInterval(timer);
    await held.release();
    assert.ok(progress.every((done, i) => i === 0 || (done >= progress[i - 1]! && done - progress[i - 1]! <= SLICE)), progress.join());
    assert.deepEqual([progress.at(-1), expected], [EVENTS, EVENTS]);
    assert.ok(pauses >= EVENTS / SLICE / 2, `the loop had ${pauses} turns`);
  });

  test("START-02 if the last line is damaged, nobody was ever told anything but the state of the check", async () => {
    const root = largeProject();
    const bytes = readFileSync(eventsFile(root));
    bytes[bytes.length - 100]! ^= 1;
    writeFileSync(eventsFile(root), bytes);
    const seams = testSeams();
    const answers: string[] = [];
    let polling: Promise<void> | undefined;
    seams.steps.at("start.load", () => {
      polling = (async () => {
        const client = new TestClient(runFile(root, "server.sock"), "start");
        for (;;) {
          try {
            answers.push((await client.call("getProject")).refused("starting").code, (await client.call("getHealth")).ok().status.state);
          } catch (error) {
            // The socket is gone with the server.
            if ((error as NodeJS.ErrnoException).code === "ERR_ASSERTION") throw error;
            return;
          }
        }
      })();
    });
    const { code, details } = await refusal(root, { seams });
    await polling;
    assert.deepEqual([code, details], ["ledger_corrupt", { line: EVENTS - 1 }]);
    assert.ok(answers.length >= 4, "the client was answered during the check");
    assert.deepEqual(new Set(answers), new Set(["starting"]));
  });

  test("START-02 the launcher waits for the end of a check that is under way", PATIENT, async () => {
    const root = largeProject(3_000);
    const seams = testSeams();
    const hold = seams.steps.hold("load.slice");
    const starting = begin(root, { seams });
    await hold.reached;
    let line: Awaited<ReturnType<typeof launch>> | undefined;
    const launching = launch(root).then((answer) => { line = answer; });
    await new Promise((resolve) => { setTimeout(resolve, 700); });
    assert.equal(line, undefined);
    hold.release();
    const server = await starting;
    await launching;
    assert.deepEqual(line, { ok: true, instance: server.about.instance });
  });
});

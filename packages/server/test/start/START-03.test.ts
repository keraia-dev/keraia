// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { lstatSync, readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { publishedServer } from "../../src/client/index.ts";
import { newProject } from "../support/project.ts";
import { testSeams } from "../support/seams.ts";
import { PATIENT, begin, canonical, clientOf, eventsIn, launch, lockFile, refusal, runFile } from "./support.ts";

const files = (root: string) => ["server.sock", "server.json"].map((name) => lstatSync(runFile(root, name)).ino);

describe("START-03 two launches at the same moment", () => {
  for (const step of ["start.inspect", "start.lock"]) {
    test(`START-03 held at ${step} while the other one became the server, the second leaves everything alone`, async () => {
      const root = canonical(newProject());
      const seams = testSeams("late");
      const hold = seams.steps.hold(step);
      const late = refusal(root, { seams });
      await hold.reached;
      const server = await begin(root);
      const before = [files(root), readFileSync(lockFile(root), "utf8")];
      hold.release();
      const { code, details } = await late;
      assert.deepEqual([code, details], ["locked", { pid: process.pid, command: "keraia serve" }]);
      assert.deepEqual([files(root), readFileSync(lockFile(root), "utf8")], before);
      (await clientOf(server).call("changeGlossary", { body: { add: ["still here"] } })).ok();
    });
  }

  test("START-03 between lock and socket the first one is already the owner", async () => {
    const root = canonical(newProject());
    const seams = testSeams("first");
    const hold = seams.steps.hold("start.room");
    const first = begin(root, { seams });
    await hold.reached;
    assert.equal((await refusal(root)).code, "locked");
    hold.release();
    const server = await first;
    (await clientOf(server).call("changeGlossary", { body: { add: ["x"] } })).ok();
    assert.equal(eventsIn(root).filter(({ type }) => type === "glossary.updated").length, 1);
  });

  test("START-03 launchers at the same time, after a server was killed: one server, and everybody gets it", PATIENT, async () => {
    const root = canonical(newProject());
    for (let round = 0; round < 3; round++) {
      const lines = await Promise.all([launch(root), launch(root), launch(root)]);
      const published = publishedServer(root)!;
      for (const line of lines) assert.deepEqual(line, { ok: true, instance: published.instance });
      process.kill(published.pid, "SIGKILL");
    }
    assert.ok((await launch(root)).ok);
    const events = eventsIn(root);
    assert.deepEqual(events.map(({ seq }) => seq), events.map((_, i) => i));
    assert.equal(events.filter(({ type }) => type === "ledger.lock_recovered").length, 3);
  });
});

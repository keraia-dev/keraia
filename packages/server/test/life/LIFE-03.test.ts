// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { ledgerOf, newProject } from "../support/project.ts";
import { startProcess } from "../support/process.ts";
import { startTestServer } from "../support/server.ts";
import { CANARY } from "./faults.ts";
import { PATIENT, hasLock, inScenario, ongoingWork, recoveriesOf, typesOf, withFaults } from "./support.ts";

const add = { body: { add: ["GPT-4"] } };
const logOf = (root: string): string => {
  const path = join(root, ".keraia/log/server.log");
  return existsSync(path) ? readFileSync(path, "utf8") : "";
};

describe("LIFE-03 a programming error in the server", () => {
  test("LIFE-03 (a) in a request: 500 as JSON, nothing recorded, and the server goes on", PATIENT, async () => {
    const { client, root, seams } = await startTestServer();
    const key = randomUUID();
    seams.steps.fail("command.validated", new Error(CANARY));
    const refused = (await client.call("changeGlossary", { ...add, key })).refused("internal");
    assert.ok(!JSON.stringify(refused).includes(CANARY));
    assert.equal(ledgerOf(root).length, 3);
    assert.equal((await client.call("changeGlossary", { ...add, key })).ok().changed, true);
  });

  test("LIFE-03 (b) in a job: the job fails with one end, and its neighbours do not notice", PATIENT, async () => {
    const work = ongoingWork();
    const { client, seams } = await startTestServer({ parts: work.parts, limits: {} });
    const stream = await client.stream();
    await stream.until("status");
    const [broken, sound] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    const { jobs } = work.core;
    const first = jobs.start({ kind: "build", equal: "a", run: () => broken.promise });
    const second = jobs.start({ kind: "export", equal: "b", run: () => sound.promise });
    broken.reject(new Error(CANARY));
    sound.resolve();
    const last = await stream.until("job", ({ data }) => data.job === second && data.endedAt !== undefined);
    assert.equal(last.data.state, "succeeded");
    const ends = stream.frames.flatMap((frame) => (frame.event === "job" && frame.data.job === first && frame.data.endedAt !== undefined ? [frame.data] : []));
    assert.deepEqual(ends.map(({ state, error }) => [state, error?.code]), [["failed", "internal"]]);
    assert.ok(!JSON.stringify([stream.frames, seams.log.entries]).includes(CANARY));
    (await client.call("changeGlossary", add)).ok();
  });

  for (const fault of ["timer", "rejection"]) {
    test(`LIFE-03 (c) nobody handles it, ${fault}: the shipped server ends with 1, and the next start takes the path of a crash`, PATIENT, async () => {
      const root = newProject();
      writeFileSync(join(root, "fault"), fault);
      const server = await withFaults(root);
      const stream = await server.client.stream();
      await stream.until("status");
      const before = ledgerOf(root).length;
      server.signal("SIGUSR1");
      assert.deepEqual(await server.exited, { code: 1, signal: null });
      // A `bye` would say that a person has stopped the server, and no client would start it again.
      await assert.rejects(stream.until("bye"));
      assert.equal(ledgerOf(root).length, before);
      assert.equal(hasLock(root), true);
      assert.match(logOf(root), /"code":"fatal","error":"Error"/);
      assert.ok(!(logOf(root) + server.log()).includes(CANARY));

      const next = await startProcess(root);
      assert.equal(next.line?.ok, true);
      assert.equal(recoveriesOf(ledgerOf(root)), 1);
    });
  }

  test("LIFE-03 (c) a command on its way is not recorded any more, and its key can be used again", PATIENT, async () => {
    const root = newProject();
    const server = await inScenario(root, "fatal in a command");
    const key = randomUUID();
    await assert.rejects(server.client.call("changeGlossary", { ...add, key }));
    assert.deepEqual(await server.exited, { code: 1, signal: null });
    assert.ok(!typesOf(ledgerOf(root)).includes("glossary.updated"));
    const next = await startProcess(root);
    const answer = await next.client.call("changeGlossary", { ...add, key });
    assert.equal(answer.ok().changed, true);
    assert.equal(answer.headers.get("idempotency-replayed"), null);
  });

  test("LIFE-03 (c) during the start: one line says so, and nothing else is printed", PATIENT, async () => {
    const root = newProject();
    const server = await inScenario(root, "fatal in the start");
    assert.deepEqual(server.line?.ok === false && [server.line.error.code, server.line.error.details], ["internal", {}]);
    assert.deepEqual(await server.exited, { code: 1, signal: null });
    assert.ok(!(JSON.stringify(server.line) + server.log() + logOf(root)).includes(CANARY));
    assert.equal((await startProcess(root)).line?.ok, true);
  });
});

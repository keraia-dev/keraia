// SPDX-License-Identifier: AGPL-3.0-only

// Mutations: a start that recovers by itself; a second recovery that removes something; a key that is known although its
// command was removed.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { eventsOf, headOf } from "../commands/support.ts";
import { TestClient } from "../support/client.ts";
import { ledgerOf } from "../support/project.ts";
import { within } from "../support/wait.ts";
import { PATIENT, bytesOf, inChild, projectWithClaims, rejectAll, scratch } from "./support.ts";

/** Runs recoveries in processes of their own, all at once. */
async function recoverAtOnce(root: string, count: number): Promise<string[]> {
  const barrier = join(scratch(), "go");
  const launchers = Array.from({ length: count }, () => {
    const child = spawn(process.execPath, [join(import.meta.dirname, "recover.ts"), root, barrier], { stdio: ["ignore", "pipe", "inherit"] });
    let output = "";
    const waiting = Promise.withResolvers<void>();
    child.stdout.setEncoding("utf8").on("data", (text: string) => { output += text; waiting.resolve(); });
    return { waiting: waiting.promise, done: new Promise<string>((resolve) => { child.once("close", () => resolve(output.split("\n")[1] ?? "")); }) };
  });
  await within(Promise.all(launchers.map(({ waiting }) => waiting)), () => "the launchers did not start");
  writeFileSync(barrier, "");
  return within(Promise.all(launchers.map(({ done }) => done)), () => "a launcher did not end");
}

describe("WRITER-07 half a command on disk while two clients and two launchers return", () => {
  for (const decidedMeanwhile of [true, false]) {
    test(`WRITER-07 30 decisions cut in half are gone as a whole, and the key counts as new${decidedMeanwhile ? ", also when somebody else has decided one of the claims" : ""}`, PATIENT, async () => {
      const project = projectWithClaims(30);
      const { root, claims } = project;
      const dying = await inChild(root, { at: ["append.partial"] });
      const seen = headOf(root);
      const known = ledgerOf(root);
      const command = { body: rejectAll(project), key: randomUUID(), seen };
      const b = await dying.client.stream(seen);
      await b.until("status");
      await assert.rejects(dying.client.call("recordDecisions", command));
      await dying.exited;
      while (await b.next().catch(() => undefined));
      assert.deepEqual(b.ledger, [], "nobody has heard of it");
      const torn = bytesOf(root);
      const lines = torn.toString().split("\n").length - 1 - known.length;
      assert.ok(lines > 5 && lines < 30, `${lines} complete lines are left`);

      const starts = await Promise.all([inChild(root), inChild(root)]);
      const codes = starts.map(({ line }) => (line?.ok === false ? line.error.code : "started"));
      assert.ok(codes.includes("ledger_torn") && codes.every((code) => code === "ledger_torn" || code === "locked"), codes.join());
      for (const { line } of starts) if (line?.ok === false && line.error.code === "ledger_torn") assert.match(line.error.message, /Nothing that was confirmed is lost/);
      assert.deepEqual(bytesOf(root), torn, "nothing recovers by itself");

      const outcomes = await recoverAtOnce(root, 2);
      assert.equal(outcomes.filter((outcome) => outcome === "recovered").length, 1, outcomes.join());
      assert.ok(outcomes.every((outcome) => ["recovered", "nothing_to_recover", "locked"].includes(outcome)), outcomes.join());
      const recovered = ledgerOf(root).slice(known.length);
      assert.equal(recovered[0]!.type, "ledger.recovered");
      assert.equal(recovered.filter(({ type }) => type === "ledger.recovered").length, 1);
      assert.ok(recovered.every(({ type }) => type.startsWith("ledger.")));

      const server = await inChild(root);
      const again = new TestClient(server.client.socket, seen);
      const stream = await again.stream(seen);
      const first = await stream.until("ledger");
      assert.deepEqual([first.data.seq, first.data.type], [known.length, "ledger.recovered"]);
      const chosen = 17;
      if (decidedMeanwhile) (await server.client.call("recordDecisions", { body: rejectAll({ ...project, claims: [claims[chosen]!] }) })).ok();
      const answer = await again.call("recordDecisions", command);
      if (decidedMeanwhile) {
        assert.deepEqual(answer.refused("decision_conflict").details, { conflicts: [{ index: chosen, code: "already_decided" }] });
      } else {
        assert.equal(answer.headers.get("idempotency-replayed"), null);
        assert.equal(answer.ok().results.length, 30);
      }
      assert.equal(eventsOf(root, command.key).length, decidedMeanwhile ? 0 : 30);
      const last = ledgerOf(root).at(-1)!;
      await stream.until("ledger", ({ data }) => data.seq === last.seq);
      assert.deepEqual(stream.ledger.map(({ data }) => data.id), ledgerOf(root).slice(known.length).map(({ id }) => id));
    });
  }
});

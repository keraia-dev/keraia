// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { newProject } from "../support/project.ts";
import { carryOver, contentOf, eventsOf, put, startCalls, startWork } from "./support.ts";

describe("WORK-04 the server dies before the end of the act is recorded", () => {
  test("WORK-04 what a command has written belongs to its run, or to nobody, and is no source", async () => {
    const root = newProject();
    const child = await startCalls(root, { calls: [["shell", { command: "make" }]], kill: "work.finished" });
    assert.equal((await child.exited).signal, "SIGKILL");
    assert.deepEqual([contentOf(root, "work/made.pdf"), eventsOf(root, "exec.completed").length], ["%PDF-1.7 made by a command", 0]);
    const [begun] = eventsOf(root, "exec.started");

    const { client, origin, stop } = await startWork({ root, scripts: {} });
    const [observed, ...others] = eventsOf(root, "workspace.observed");
    assert.deepEqual([observed!.data.at, observed!.data.run, observed!.session, observed!.actor.kind, observed!.data.changes.map(({ path }) => path), others.length], ["recovery", begun!.data.run, begun!.session, "kernel", ["made.pdf"], 0]);
    const { versions } = (await client.call("getWorkspaceHistory", { params: { path: "made.pdf" } })).ok();
    assert.deepEqual(versions.map(({ by, run }) => [by, run]), [["interrupted_run", begun!.data.run]]);
    assert.equal(await origin(carryOver(root, "made.pdf")), "fail");
    assert.equal(await origin(put(root, "library/paper.pdf", "of the person")), "pass", "whatever is new and elsewhere is not from there");

    await stop();
    await startWork({ root, scripts: {} });
    assert.equal(eventsOf(root, "workspace.observed").length, 1, "the next start has nothing to close");
  });

  // Before the file is there, and with the new content beside the old one. The ledger is ahead of the disk in both.
  for (const step of ["work.recorded", "work.written"]) {
    test(`WORK-04 the text of ws_write is known as the agent's before the file has it (${step})`, async () => {
      const root = newProject();
      const child = await startCalls(root, { calls: [["ws_write", { path: "x.pdf", content: "%PDF of the agent" }]], kill: step });
      assert.equal((await child.exited).signal, "SIGKILL");
      const { origin, call } = await startWork({ root, scripts: { look: () => {} } });
      assert.equal(await origin(put(root, "library/x.pdf", "%PDF of the agent")), "fail");
      // The ledger said something that did not happen, and the next look corrects it.
      await call("shell", { command: "look" });
      const [observed] = eventsOf(root, "workspace.observed");
      const change = observed!.data.changes.find(({ path }) => path === "x.pdf");
      assert.deepEqual(change, { path: "x.pdf", before: eventsOf(root, "workspace.written")[0]!.data.blob, after: null });
    });
  }
});

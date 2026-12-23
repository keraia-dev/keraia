// SPDX-License-Identifier: AGPL-3.0-only

// The rules themselves are in packages/kernel/test/workspace/origin.test.ts. Here are real files with the times the file
// system gives them. The import that asks is for SRC.

import assert from "node:assert/strict";
import { copyFileSync, readFileSync, renameSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { Ledger } from "@keraia/kernel/core";
import { projectPaths } from "@keraia/kernel/project";
import { knowLedger, newProject } from "../support/project.ts";
import { aMoment, eventsOf, gate, put, startCalls, startWork } from "./support.ts";

const later = async (root: string, path: string): Promise<string> => { await aMoment(); return put(root, path, `content of ${path}`); };

describe("WORK-05 a file leaves work/ before any list has seen it", () => {
  for (const how of ["moved", "copied"] as const) {
    test(`WORK-05 (a) ${how} into library/ while the command runs: nobody can say, not even later`, async () => {
      const held = gate();
      const { call, root, origin } = await startWork({ scripts: { make: async ({ file }) => { writeFileSync(file("p.pdf"), "made"); await held.wait(); } } });
      const running = call("shell", { command: "make" });
      await held.arrived;
      const paper = join(root, "library/p.pdf");
      (how === "moved" ? renameSync : copyFileSync)(join(root, "work/p.pdf"), paper);
      assert.equal(await origin(paper), how === "moved" ? "inconclusive" : "fail", "a copy leaves the original in work/, where it can be seen");
      utimesSync(paper, new Date(0), new Date(0));
      assert.notEqual(await origin(paper), "pass", "the time of the content can be set back by anybody");
      held.open();
      await running;
      assert.equal(await origin(paper), how === "moved" ? "inconclusive" : "fail");
    });
  }

  test("WORK-05 (b) the server died, and the file was moved before the next start", async () => {
    const root = newProject();
    const child = await startCalls(root, { calls: [["shell", { command: "make" }]], kill: "work.finished" });
    await child.exited;
    const paper = join(root, "library/made.pdf");
    renameSync(join(root, "work/made.pdf"), paper);
    const { origin } = await startWork({ root, scripts: {} });
    assert.deepEqual(eventsOf(root, "workspace.observed").map(({ data }) => data.changes), [[]], "work/ has nothing to show");
    assert.equal(await origin(paper), "inconclusive");
    assert.equal(await origin(await later(root, "library/other.pdf")), "pass");
  });

  test("WORK-05 (c) the events of the run are lost, and a person has accepted that", async () => {
    const { call, root, stop } = await startWork({ scripts: { make: ({ file }) => { writeFileSync(file("made.pdf"), "made"); renameSync(file("made.pdf"), join(file("."), "../library/made.pdf")); } } });
    await call("shell", { command: "make" });
    await stop();
    const file = join(projectPaths(root).ledger, "events.jsonl");
    const lines = readFileSync(file, "utf8").split("\n");
    writeFileSync(file, `${lines.slice(0, lines.findIndex((line) => line.includes('"exec.started"'))).join("\n")}\n`);
    Ledger.recover(projectPaths(root).ledger, { acceptLostEventsBy: { kind: "human", username: "tester" } }).close();
    knowLedger(root);

    const { origin } = await startWork({ root, scripts: {} });
    assert.equal(eventsOf(root, "exec.started").length, 0);
    assert.deepEqual(eventsOf(root, "workspace.observed").map(({ data }) => [data.at, data.run]), [["recovery", undefined]], "the start has looked, so the time without a list has an end");
    assert.equal(await origin(join(root, "library/made.pdf")), "inconclusive");
    assert.equal(await origin(await later(root, "library/other.pdf")), "pass");
  });

  test("WORK-05 without a run every file passes, and one that was made elsewhere passes after a run, too", async () => {
    const { call, root, origin } = await startWork({ scripts: { make: ({ file }) => { writeFileSync(file("made.pdf"), "made"); } } });
    const paper = put(root, "library/paper.pdf", "paper");
    assert.equal(await origin(paper), "pass");
    await call("shell", { command: "make" });
    assert.equal(await origin(await later(root, "library/later.pdf")), "pass");
  });

  test("WORK-05 (d) what the person had put into work/ before the agent wrote anything stays the person's", async () => {
    const { call, root, origin } = await startWork({ scripts: { make: ({ file }) => { writeFileSync(file("made.pdf"), "made"); } } });
    put(root, "work/paper.pdf", "paper");
    await call("ws_write", { path: "notes.md", content: "notes" });
    await call("shell", { command: "make" });
    await aMoment();
    for (const name of ["paper", "made"]) copyFileSync(join(root, `work/${name}.pdf`), join(root, `library/${name}.pdf`));
    assert.deepEqual([await origin(join(root, "library/paper.pdf")), await origin(join(root, "library/made.pdf"))], ["pass", "fail"]);
    assert.deepEqual(eventsOf(root, "workspace.observed").map(({ data }) => data.changes.map(({ path }) => path)), [["paper.pdf"]]);
  });

  test("WORK-05 (d) a paper that the agent has copied into work/ is imported, and what the agent made and somebody copied is not", async () => {
    const { call, root, origin, seams } = await startWork({ scripts: { copy: ({ file }) => { copyFileSync(join(file("."), "../library/paper.pdf"), file("copy.pdf")); }, make: ({ file }) => { writeFileSync(file("made.pdf"), "made"); } } });
    const paper = put(root, "library/paper.pdf", "paper");
    // The command begins well after the paper has its place.
    seams.clock.advance(60_000);
    await call("shell", { command: "copy" });
    assert.equal(await origin(paper), "pass");
    seams.clock.advance(-60_000);
    await call("shell", { command: "make" });
    const made = join(root, "library/made.pdf");
    copyFileSync(join(root, "work/made.pdf"), made);
    assert.equal(readFileSync(made, "utf8"), "made");
    assert.equal(await origin(made), "fail");
  });
});

// SPDX-License-Identifier: AGPL-3.0-only

// From a file of the agent to the import of the person and back: importLibrary of SRC with the shell and the files of WORK.
// Only the text of a PDF comes from a script.

import assert from "node:assert/strict";
import { copyFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import type { Ulid } from "@keraia/schema";
import type { JobResult } from "../../src/contract/index.ts";
import { createJobs } from "../../src/jobs/index.ts";
import { createOutside } from "../../src/outside/index.ts";
import { createSourcesWith } from "../../src/sources/index.ts";
import { fakeExtractor, paper } from "../sources/support.ts";
import { newProject } from "../support/project.ts";
import { type Script, scriptedShell } from "./scripted.ts";
import { type WorkServer, aMoment, carryOver, eventsOf, gate, hashOf, put, startCalls, startWork } from "./support.ts";

type Report = NonNullable<JobResult["import"]>;
const pdf = (title: string): string => `%PDF-1.7\n${paper(title)}`;

/** A server that can import. `importAll` runs the job to its end. */
async function startImporting(root = newProject(), scripts: Readonly<Record<string, Script>> = {}): Promise<WorkServer & { importAll(): Promise<Report> }> {
  const ends = new Map<Ulid, Promise<unknown>>();
  const server = await startWork({
    root, sources: (core) => createSourcesWith(core),
    parts: {
      outside: (surroundings) => ({ ...createOutside(surroundings), extractor: fakeExtractor(), shell: scriptedShell(root, scripts) }),
      createJobs(deps) {
        const jobs = createJobs(deps);
        const start = jobs.start.bind(jobs);
        return Object.assign(jobs, {
          start(request: Parameters<typeof start>[0]) {
            const { promise, resolve, reject } = Promise.withResolvers<unknown>();
            const job = start({ ...request, run: async (context) => { const result = request.run(context); result.then(resolve, reject); return result; } });
            ends.set(job, promise);
            return job;
          },
        });
      },
    },
  });
  return {
    ...server,
    async importAll() {
      const { job } = (await server.client.call("importLibrary", { body: { from: "folder" } })).ok();
      return (await ends.get(job.job) as JobResult).import!;
    },
  };
}
const refusals = ({ refused }: Report): Record<string, string> => Object.fromEntries(refused.map(({ path, reason }) => [path, reason]));

describe("the import of a file that the agent may have made", () => {
  test("WORK-02 WORK-18 a copy from work/ is refused, whoever wrote it there, and a paper is taken", async () => {
    const { call, root, importAll } = await startImporting(undefined, { make: ({ file }) => { writeFileSync(file("shell.pdf"), pdf("Of the shell")); } });
    await call("ws_write", { path: "tool.pdf", content: pdf("Of the tool") });
    await call("shell", { command: "make" });
    put(root, "work/late.pdf", pdf("Of nobody"));
    for (const name of ["shell", "tool", "late"]) copyFileSync(join(root, `work/${name}.pdf`), join(root, `library/${name}.pdf`));
    await aMoment();
    put(root, "library/paper.pdf", pdf("Of the person"));
    const report = await importAll();
    assert.deepEqual(refusals(report), { "library/late.pdf": "agent_file", "library/shell.pdf": "agent_file", "library/tool.pdf": "agent_file" });
    assert.deepEqual([report.imported, report.sources], [1, [`file:${hashOf(pdf("Of the person"))}`]], "the ID is the hash of the bytes");
    const snapshots = eventsOf(root, "snapshot.stored").map(({ data }) => data.content.sha256);
    assert.deepEqual(snapshots, [hashOf(pdf("Of the person"))]);
  });

  test("WORK-04 a file that a command had made when the server died is refused after the next start", async () => {
    const root = newProject();
    const child = await startCalls(root, { calls: [["shell", { command: "make" }]], kill: "work.finished" });
    await child.exited;
    const { importAll } = await startImporting(root);
    carryOver(root, "made.pdf");
    assert.deepEqual(refusals(await importAll()), { "library/made.pdf": "agent_file" });
  });

  test("WORK-05 a file that left work/ during a command waits, and a new copy of it is taken", async () => {
    const held = gate();
    const { call, root, importAll } = await startImporting(undefined, { make: async ({ file }) => { writeFileSync(file("p.pdf"), pdf("Moved")); await held.wait(); } });
    const running = call("shell", { command: "make" });
    await held.arrived;
    renameSync(join(root, "work/p.pdf"), join(root, "library/p.pdf"));
    assert.deepEqual(refusals(await importAll()), { "library/p.pdf": "origin_unknown" });
    held.open();
    await running;
    assert.deepEqual(refusals(await importAll()), { "library/p.pdf": "origin_unknown" });
    assert.deepEqual(eventsOf(root, "check.recorded").map(({ data }) => [data.code, data.verdict, "reason" in data && data.reason]), [["D-ORIGIN", "inconclusive", "cannot_determine"]]);
    // The way out: the person says by a copy, made while nothing runs, that this file is theirs.
    await aMoment();
    copyFileSync(join(root, "library/p.pdf"), join(root, "library/copy.pdf"));
    rmSync(join(root, "library/p.pdf"));
    const report = await importAll();
    assert.deepEqual([report.imported, refusals(report)], [1, {}]);
  });

  test("WORK-14 a link in library/ that leads into work/ or .keraia/ brings nothing in", async () => {
    const { call, root, importAll } = await startImporting();
    await call("ws_write", { path: "made.pdf", content: pdf("Made") });
    symlinkSync("../work/made.pdf", join(root, "library/one.pdf"));
    symlinkSync("../work", join(root, "library/all"));
    symlinkSync("../.keraia/ledger", join(root, "library/ledger"));
    const report = await importAll();
    assert.deepEqual([report.imported, report.sources, eventsOf(root, "snapshot.stored").length], [0, [], 0]);
  });
});

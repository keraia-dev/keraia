// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { type KillAt, startProcess } from "../support/process.ts";
import { ledgerOf } from "../support/project.ts";
import { testSeams } from "../support/seams.ts";
import { DOCUMENT, REPORT, buildsIn, changed, copyOf, files, recorded, serve } from "./support.ts";

/** The document as it was built, or `undefined` if the files are of no one build. */
const whole = (found: Record<string, string>, builds: Record<string, string>[]) => builds.find((build) => JSON.stringify(build) === JSON.stringify(found));
const CHANGED = ["build-report.json", "review-redacted.tex", "review.tex", "sections/limits.tex"];

/** Made once, outside of every test, whose end would remove it, and copied for each kill. */
const made = await changed();
const early: KillAt[] = [{ step: "build.begin" }, { step: "blob.written", after: 3 }, { step: "build.stored" }, { step: "append.before", after: 0 }, { step: "append.partial" }];
const late: KillAt[] = [
  { step: "sync.after" }, { step: "publish.after" }, { step: "output.begin" }, ...[0, 1, 2, 3, 4, 5, 6].map((count) => ({ step: "output.file", after: count })),
  { step: "output.open" }, { step: "output.rename" }, { step: "output.rename", after: 1 }, { step: "output.report" }, { step: "output.rename", after: 3 }, { step: "output.done" },
];
for (const [kill, isRecorded] of [...early.map((kill) => [kill, false] as const), ...late.map((kill) => [kill, true] as const)]) {
  test(`BUILD-02 killed at ${kill.step} ${kill.after ?? 0}: no mixture looks finished, and the next start or the same command gives the same bytes`, async () => {
    const { root, old, next } = made;
    assert.deepEqual(Object.keys(next).filter((path) => next[path] !== old[path]), CHANGED);
    const copy = copyOf(root);
    const [key, builds] = [randomUUID(), buildsIn(copy).length];
    const killed = await startProcess(copy, kill);
    const { client } = killed;
    await client.call("startBuild", { params: { document: DOCUMENT }, key }).catch(() => undefined);
    assert.equal((await killed.exited).signal, "SIGKILL", killed.log());

    const found = Object.fromEntries(Object.entries(files(copy)).filter(([path]) => !path.includes(".tmp-")));
    if (REPORT in found) assert.ok(whole(found, [old, next]), `a report next to files of another build: ${Object.keys(found)}`);
    if (!isRecorded) assert.deepEqual(files(copy), old, "nothing is written before the build is recorded");
    // Half a line at the end is asked about, and a person takes it away (WRITER-06).
    if (kill.step === "append.partial") return;

    const { output, start, end, stop } = await serve({ root: copy });
    assert.equal(output().state, isRecorded ? "current" : "stale");
    assert.deepEqual(files(copy), isRecorded ? next : old);
    const repeated = await start({}, { key });
    if (isRecorded) assert.deepEqual([repeated.job.state, repeated.job.document], ["succeeded", DOCUMENT], "the key has its build and starts nothing");
    else assert.ok((await end(repeated.job.job)).ok, "the key starts it again");
    assert.deepEqual([files(copy), output().state, buildsIn(copy).length], [next, "current", builds + 1]);
    await stop();
  });
}

test("BUILD-02 a full disk between two files: the build fails, says so in the state, and the next one completes it", async () => {
  const { root, next } = await changed();
  const { start, end, output, seams, build } = await serve({ root });
  let left = 2;
  const file = (): void => {
    if (left-- > 0) return seams.steps.at("output.open", file);
    seams.sync.failNext(Object.assign(new Error("no space left on device"), { code: "ENOSPC" }));
  };
  seams.steps.at("output.open", file);
  const ended = await end((await start()).job.job);
  assert.equal(ended.ok, false);
  const found = files(root);
  assert.equal(REPORT in found, false, "nobody takes this for a finished build");
  assert.deepEqual(Object.keys(found).filter((path) => path.includes(".tmp-")), []);
  assert.deepEqual([output().state, output().modified], ["stale", []]);
  await build();
  assert.deepEqual([files(root), output().state], [next, "current"]);
});

test("BUILD-02 a start that cannot write the files is a start all the same, and the next one finishes them", async () => {
  const { root, next } = await changed();
  const killed = await startProcess(root, { step: "output.file", after: 2 });
  await killed.client.call("startBuild", { params: { document: DOCUMENT } }).catch(() => undefined);
  await killed.exited;
  const seams = testSeams("a full disk");
  seams.steps.at("output.open", () => seams.sync.failNext(Object.assign(new Error("no space left on device"), { code: "ENOSPC" })));
  const { output, stop } = await serve({ root, seams });
  assert.equal(output().state, "stale");
  assert.deepEqual(seams.log.entries.filter(({ code }) => code.startsWith("output_")).map(({ level, code }) => [level, code]), [["warn", "output_unfinished"]]);
  assert.equal(REPORT in files(root), false);
  await stop();
  const again = await serve({ root });
  assert.deepEqual([files(root), again.output().state], [next, "current"]);
  assert.equal(ledgerOf(root).filter(({ type }) => type === "document.built").length, 2);
  assert.deepEqual(files(root), recorded(root, buildsIn(root)[1]!.data));
});

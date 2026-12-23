// SPDX-License-Identifier: AGPL-3.0-only

// What docs/api says about startBuild, apart from the files.

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, readdirSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { KERNEL } from "../../../kernel/test/document/support/desk.ts";
import { DOCUMENT, buildsIn, copyOf, files, out, project, serve, sign } from "./support.ts";
import { ledgerOf } from "../support/project.ts";

const params = { document: DOCUMENT };

test("an equal build that runs is joined, and one key leads to one build, also after a restart", async () => {
  const { root, desk } = project();
  const { client, start, end, seams, stop } = await serve({ root, desk });
  const held = seams.steps.hold("output.file");
  const key = randomUUID();
  const first = await start({}, { key });
  assert.deepEqual([first.changed, first.job.kind, first.job.document], [true, "build", DOCUMENT]);
  await held.reached;
  const joined = await start({ targets: ["clean", "review"] });
  assert.deepEqual([joined.changed, joined.job.job], [false, first.job.job]);
  const repeated = await client.call("startBuild", { params, body: {}, key });
  assert.deepEqual([repeated.ok().job.job, repeated.headers.get("idempotency-replayed")], [first.job.job, "true"]);
  held.release();
  const ended = await end(first.job.job);
  assert.ok(ended.ok);
  const [{ data }] = buildsIn(root) as [ReturnType<typeof buildsIn>[0]];
  assert.deepEqual(ended.result.build, {
    build: data.build, document: DOCUMENT, profile: "draft", targets: ["review", "clean"], documentHash: data.ir.sha256, omitted: 3,
    files: [...data.files.map(({ path, content }) => ({ path: `out/${DOCUMENT}/${path}`, sha256: content.sha256 })), { path: `out/${DOCUMENT}/build-report.json`, sha256: data.report.sha256 }],
  });
  await stop();
  const again = await serve({ root, desk });
  desk.write("Now another build would be due.");
  const late = await again.client.call("startBuild", { params, body: {}, key });
  assert.equal(late.headers.get("idempotency-replayed"), "true");
  assert.deepEqual([late.ok().job.state, late.ok().job.kind, late.ok().job.job, buildsIn(root).length], ["succeeded", "build", data.build, 1]);
});

test("while the files are those of the document as it is, a new build is a job that has already succeeded", async () => {
  const { root, desk } = project();
  const { start, end, stop } = await serve({ root, desk });
  const first = await start({ pdf: true });
  await end(first.job.job);
  const events = ledgerOf(root).length;
  const second = await start({ pdf: true });
  assert.deepEqual([second.changed, second.job.state, second.job.job], [false, "succeeded", first.job.job], "without TeX another build would have no PDF either");
  const clean = await start({ targets: ["clean"] });
  assert.equal(clean.changed, true, "other targets are another build");
  assert.equal((await end(clean.job.job)).ok, true);
  await stop();
  const again = await serve({ root });
  const { changed, job } = await again.start({ targets: ["clean"] });
  assert.deepEqual([changed, job.state], [false, "succeeded"], "also after a restart");
  assert.equal(ledgerOf(root).length, events + 1);
});

test("a search changes the report but no label, so the output stays current and can be built again", async () => {
  const { root, desk } = project();
  const { build, start, output } = await serve({ root, desk });
  await build();
  desk.search("another query");
  assert.equal(output().state, "current");
  assert.equal((await start()).changed, true);
});

test("JOB-01 the job that stands for a build of an earlier process can be read, with its result, also by its old key", async () => {
  const { root, desk } = project();
  const first = await serve({ root, desk });
  const made = await first.build();
  await first.stop();
  const { client, start } = await serve({ root });
  const { changed, job } = await start();
  assert.deepEqual([changed, job.state, job.result], [false, "succeeded", undefined]);
  const read = (await client.call("getJob", { params: { job: job.job } })).ok();
  assert.deepEqual(read, { ...job, result: { build: made } });
  assert.equal((await client.call("cancelJob", { params: { job: job.job } })).ok().changed, false);
  (await client.call("getJob", { params: { job: desk.id() } })).refused("not_found");
});

test("a draft takes the place of the signed files only when somebody builds one, and a late finish does not bring them back", async () => {
  const { root, desk } = project();
  const { build, outputs, output } = await serve({ root, desk });
  const { built } = await outputs.record({ document: DOCUMENT, profile: "release", signal: new AbortController().signal });
  assert.deepEqual([output().state, files(root)], ["none", {}]);
  sign(desk, built.data);
  await outputs.write(built.data.build);
  assert.deepEqual([output().state, output().profile], ["current", "release"]);
  const draft = await build();
  assert.deepEqual([output().state, output().profile, output().build], ["current", "draft", draft.build]);
  await outputs.write(built.data.build);
  assert.deepEqual([output().profile, output().build], ["draft", draft.build]);
});

test("a build that is cancelled before it was recorded leaves the files as they are; after that it is finished", async () => {
  const { root, desk } = project();
  const { build, start, end, jobs, seams, output } = await serve({ root, desk });
  await build();
  const old = files(root);
  desk.write("Another text.");
  for (const [step, state] of [["build.stored", "stale"], ["output.file", "current"]] as const) {
    const held = seams.steps.hold(step);
    const { job } = await start();
    await held.reached;
    assert.equal(jobs.cancel(job.job), "asked");
    held.release();
    assert.equal((await end(job.job)).ok, state === "current");
    assert.equal(output().state, state);
    if (state === "stale") assert.deepEqual(files(root), old);
  }
  assert.equal(buildsIn(root).length, 2);
});

test("a ledger that names other places for the files of a build gets nothing written, read or removed there", async () => {
  const { root, desk } = project();
  const { build, outputs, output } = await serve({ root, desk });
  await build();
  const { data } = buildsIn(root)[0]!;
  const settings = readFileSync(join(root, "keraia.toml"), "utf8");
  const paths = ["../../keraia.toml", "../review/../../evil.tex", "/tmp/keraia-evil.tex", "edited/mine.tex", "sections/../../../evil.tex", ".latexmkrc", "sections\\..\\evil.tex"];
  const foreign = { ...data, build: desk.id(), files: [...data.files, ...paths.map((path) => ({ path, content: data.report }))] };
  desk.record({ type: "document.built", actor: KERNEL, session: desk.session, data: foreign });
  rmSync(out(root, "refs.bib"));
  const before = readdirSync(root).sort();
  await outputs.write(foreign.build);
  assert.deepEqual([output().state, output().build], ["current", foreign.build]);
  assert.deepEqual(Object.keys(files(root)).sort(), [...data.files.map(({ path }) => path), "build-report.json"].sort());
  assert.deepEqual([readdirSync(root).sort(), existsSync("/tmp/keraia-evil.tex")], [before, false]);
  assert.equal(readFileSync(join(root, "keraia.toml"), "utf8"), settings);
});

test("an unknown document is not found", async () => {
  const { root, desk } = project();
  const { client, outputs, records } = await serve({ root, desk });
  (await client.call("startBuild", { params: { document: "other" }, body: {} })).refused("not_found");
  assert.deepEqual(records.history.read((state) => outputs.view(state, "other")), { state: "none", modified: [], outdated: [] });
});

test("a project that is moved away during a build does not come back in part", async () => {
  const { root, desk } = project();
  const { start, end, seams, stop } = await serve({ root, desk });
  const held = seams.steps.hold("output.file");
  const { job } = await start();
  await held.reached;
  renameSync(root, `${root}-moved`);
  held.release();
  assert.equal((await end(job.job)).ok, false);
  assert.equal(existsSync(root), false);
  await stop();
  renameSync(`${root}-moved`, root);
  // The lock was not given back, because it was not at its place. A copy does not have it.
  assert.equal((await serve({ root: copyOf(root) })).output().state, "current");
});

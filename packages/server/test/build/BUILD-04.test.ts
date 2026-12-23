// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { test } from "node:test";
import { DOCUMENT, REPORT, buildsIn, files, out, project, read, serve } from "./support.ts";

const INTRO = "sections/results.tex";
const name = (path: string) => `out/${DOCUMENT}/${path}`;
const edit = (root: string, path = INTRO, add = "\nMine.\n") => { const text = read(root, path) + add; writeFileSync(out(root, path), text); return text; };

async function built() {
  const { root, desk } = project();
  const server = await serve({ root, desk });
  await server.build();
  return { ...server, desk };
}

test("BUILD-04 an edited file refuses the build, also with its old size and time, and with consent there is a copy of it", async () => {
  const { root, client, build, output, records } = await built();
  const path = out(root, INTRO);
  const { size, atime, mtime } = statSync(path);
  const text = read(root, INTRO).replace("We think", "We knew.").slice(0, size);
  writeFileSync(path, text);
  utimesSync(path, atime, mtime);
  assert.equal(statSync(path).size, size);
  const head = records.history.head.seq;

  for (let i = 0; i < 2; i++) {
    const refused = (await client.call("startBuild", { params: { document: DOCUMENT }, body: {} })).refused("output_modified");
    assert.deepEqual(refused.details, { files: [name(INTRO)] });
  }
  assert.deepEqual([read(root, INTRO), records.history.head.seq], [text, head], "nothing was written anywhere");
  assert.deepEqual([output().state, output().modified], ["modified", [name(INTRO)]]);

  await build({ replaceModified: true });
  assert.equal(output().state, "current");
  assert.notEqual(read(root, INTRO), text);
  assert.deepEqual(readdirSync(out(root, "edited")).map((copy) => readFileSync(out(root, "edited", copy), "utf8")), [text]);
});

test("BUILD-04 no copy of an edit takes the place of another one", async () => {
  const { root, build } = await built();
  const text = edit(root);
  await build({ replaceModified: true });
  const [copy] = readdirSync(out(root, "edited"));
  writeFileSync(out(root, "edited", copy!), "I went on with the copy.");
  assert.equal(edit(root), text);
  await build({ replaceModified: true });
  assert.deepEqual(readdirSync(out(root, "edited")).map((copy) => readFileSync(out(root, "edited", copy), "utf8")).sort(), ["I went on with the copy.", text].sort());
});

test("BUILD-04 files that Keraia did not write are left alone, unless they lie where the build writes; a deleted one comes back", async () => {
  const { root, desk, build, client, output } = await built();
  writeFileSync(out(root, "paper.tex"), "\\input{sections/results}");
  mkdirSync(out(root, "figures"));
  writeFileSync(out(root, "figures", "review.tex"), "a drawing");
  writeFileSync(out(root, "sections", "outlook.tex"), "My outlook.");
  rmSync(out(root, "refs.bib"));
  assert.deepEqual([output().state, output().modified], ["stale", []]);
  await build();
  assert.deepEqual([output().state, output().modified], ["current", []]);
  assert.deepEqual([read(root, "paper.tex"), read(root, "figures/review.tex"), read(root, "sections/outlook.tex")], ["\\input{sections/results}", "a drawing", "My outlook."]);

  desk.write("What comes next.", { section: "outlook", title: "Outlook" });
  const refused = (await client.call("startBuild", { params: { document: DOCUMENT }, body: {} })).refused("output_modified");
  assert.deepEqual(refused.details, { files: [name("sections/outlook.tex")] }, "the next build would write here");
  await build({ replaceModified: true });
  assert.match(read(root, "sections/outlook.tex"), /What comes next/);
  assert.equal(readFileSync(out(root, "edited", readdirSync(out(root, "edited"))[0]!), "utf8"), "My outlook.");
});

test("BUILD-04 before the first build any file in the place of one of its files refuses it", async () => {
  const other = project();
  const elsewhere = await serve({ ...other, typesetter: async () => Buffer.from("%PDF") });
  await elsewhere.build({ pdf: true });
  const all = Object.keys(files(other.root)).sort();
  assert.equal(all.length, 10);

  const { root, desk } = project();
  for (const path of all) {
    mkdirSync(dirname(out(root, path)), { recursive: true });
    writeFileSync(out(root, path), `mine: ${path}`);
  }
  const { client, build, output } = await serve({ root, desk });
  assert.equal(output().state, "none");
  const refused = (await client.call("startBuild", { params: { document: DOCUMENT }, body: {} })).refused("output_modified");
  assert.deepEqual(refused.details, { files: all.map(name) });
  assert.equal(buildsIn(root).length, 0);
  await build({ replaceModified: true });
  assert.equal(output().state, "current");
  assert.equal(read(root, "review.pdf"), "mine: review.pdf", "this build has no PDF, and the file is not Keraia's");
  assert.deepEqual(readdirSync(out(root, "edited")).map((copy) => readFileSync(out(root, "edited", copy), "utf8")).sort(), all.filter((path) => path !== "review.pdf").map((path) => `mine: ${path}`).sort());
});

test("BUILD-04 an edit while the build waits: nothing is recorded, and the job names the file", async () => {
  const { root, desk, start, end, seams, records } = await built();
  desk.write("Another text.", { section: "limits", title: "Limits" });
  const held = seams.steps.hold("build.begin");
  const { job } = await start();
  await held.reached;
  const text = edit(root);
  const head = records.history.head.seq;
  held.release();
  assert.deepEqual(await end(job.job), { ok: false, code: "output_modified", files: [name(INTRO)] });
  assert.deepEqual([read(root, INTRO), records.history.head.seq], [text, head]);
});

for (const [when, step] of [["between two files", "output.file"], ["while its successor is being written", "output.open"], ["right before the rename", "output.rename"]] as const) {
  test(`BUILD-04 an edit ${when} is not overwritten, and the job names the file`, async () => {
    const { root, desk, start, end, seams, output } = await built();
    desk.write("Another text.\nAnd one more.", { section: "results", title: "Results" });
    let text = "";
    seams.steps.passed.length = 0;
    /** The edited file is the last of the seven, so the others were written before. */
    const at = (): void => {
      if (seams.steps.passed.filter((passed) => passed === "output.file").length < 7) return seams.steps.at(step, at);
      text = edit(root);
    };
    seams.steps.at(step, at);
    const { job } = await start();
    assert.deepEqual(await end(job.job), { ok: false, code: "output_modified", files: [name(INTRO)] });
    assert.ok(text.endsWith("Mine.\n"));
    assert.equal(read(root, INTRO), text);
    assert.match(read(root, "review.tex"), /And one more/, "the others are written");
    assert.deepEqual([output().state, output().modified], ["modified", [name(INTRO)]]);
    assert.deepEqual(readdirSync(out(root)).filter((name) => name.startsWith(".tmp-")), []);
  });
}

test("BUILD-04 a folder or a pipe in the place of a file counts as edited and is moved away as it is", async () => {
  const { root, client, build, output } = await built();
  rmSync(out(root, "refs.bib"));
  mkdirSync(out(root, "refs.bib"));
  writeFileSync(out(root, "refs.bib", "note.txt"), "mine");
  rmSync(out(root, REPORT));
  execFileSync("mkfifo", [out(root, REPORT)]);
  const refused = (await client.call("startBuild", { params: { document: DOCUMENT }, body: {} })).refused("output_modified");
  assert.deepEqual([refused.details, output().modified], [{ files: [name(REPORT), name("refs.bib")] }, [name(REPORT), name("refs.bib")]]);
  await build({ replaceModified: true });
  assert.deepEqual(readdirSync(out(root, "edited")).sort(), ["other-build-report.json", "other-refs.bib"]);
  assert.equal(readFileSync(out(root, "edited", "other-refs.bib", "note.txt"), "utf8"), "mine");
  assert.equal(output().state, "current");
  assert.equal(buildsIn(root).length, 2);
});

test("BUILD-04 a gate can ask the same question before it begins", async () => {
  const { root, outputs, records } = await built();
  const check = () => records.history.read((state) => outputs.check(state, DOCUMENT));
  check();
  edit(root);
  assert.throws(check, { code: "output_modified", details: { files: [name(INTRO)] } });
});

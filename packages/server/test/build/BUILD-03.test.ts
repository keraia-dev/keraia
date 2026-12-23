// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { test } from "node:test";
import { BlobStore } from "@keraia/kernel/core";
import { projectPaths } from "@keraia/kernel/project";
import type { BlobLabel } from "@keraia/schema";
import { KERNEL } from "../../../kernel/test/document/support/desk.ts";
import { startProcess } from "../support/process.ts";
import { DOCUMENT, REPORT, buildsIn, changed, copyOf, files, out, project, read, recorded, serve, sign } from "./support.ts";

const signal = new AbortController().signal;
const put = (path: string, text: string) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); };

/** Made once, outside of every test, whose end would remove it, and copied for each kill. */
const made = await changed();
const FILES = 8;
for (let count = 0; count <= FILES; count++) {
  test(`BUILD-03 killed after ${count} of ${FILES} files: what a person edits before the next start stays, whatever build it was of, and everything else is finished`, async () => {
    const { root, old, next } = made;
    const paths = Object.keys(next).filter((path) => path !== REPORT);
    assert.equal(paths.length, FILES);
    const differ = paths.filter((path) => old[path] !== next[path]);
    const copy = copyOf(root);
    const killed = await startProcess(copy, count < FILES ? { step: "output.file", after: count } : { step: "output.report" });
    await killed.client.call("startBuild", { params: { document: DOCUMENT } }).catch(() => undefined);
    assert.equal((await killed.exited).signal, "SIGKILL", killed.log());
    const found = files(copy);
    const isNew = (path: string) => found[path] === next[path];
    assert.deepEqual(differ.filter(isNew), differ.filter((path) => paths.indexOf(path) < count));

    // One of build N, one of build N+1, as far as there are any; one that is gone, and one where something else is now.
    const edited = [differ.find((path) => !isNew(path)), differ.find(isNew)].filter((path) => path !== undefined);
    for (const path of edited) put(out(copy, path), `${found[path]}\nMy own sentence.\n`);
    rmSync(out(copy, "refs.bib"));
    rmSync(out(copy, "keraia-review.sty"));
    put(out(copy, "keraia-review.sty"), "% my own macros\n");
    const mine = [...edited, "keraia-review.sty"];

    const { output, stop } = await serve({ root: copy });
    const after = files(copy);
    for (const path of Object.keys(next)) {
      if (path === "keraia-review.sty") assert.equal(after[path], "% my own macros\n");
      else if (mine.includes(path)) assert.equal(after[path], `${found[path]}\nMy own sentence.\n`, path);
      else assert.equal(after[path], next[path], path);
    }
    assert.deepEqual(Object.keys(after).sort(), Object.keys(next).sort(), "and nothing was moved");
    const { state, modified } = output();
    assert.deepEqual([state, modified], ["modified", mine.map((path) => `out/${DOCUMENT}/${path}`).sort()]);
    await stop();
    await (await serve({ root: copy })).stop();
    assert.deepEqual(files(copy), after, "a further start leaves it so");
  });
}

test("BUILD-03 after a signature the files come from the blobs of the build that was signed, whatever the present builder would make of it", async () => {
  const { root, desk } = project();
  const { build, outputs, stop } = await serve({ root, desk });
  await build();
  const draft = files(root);
  const { built } = await outputs.record({ document: DOCUMENT, profile: "release", signal });
  // As another version of the program had built it: the same document, other bytes.
  const old = (text: string) => text.replace("builder@1", "builder@9");
  const store = new BlobStore(projectPaths(root).blobs);
  const data = {
    ...built.data, build: desk.id(), algorithms: { ...built.data.algorithms, builder: "builder@9" },
    files: built.data.files.map(({ path, content: { sha256, ...label } }) => ({ path, content: store.put(old(store.getText({ sha256, ...label })), label as BlobLabel) })),
  };
  desk.record({ type: "document.built", actor: KERNEL, session: desk.session, data });
  assert.deepEqual(files(root), draft, "a build of the gate is not written before somebody has signed it");
  sign(desk, data);
  await stop();
  // The server died after two files, and one of those that are left was edited.
  const signed = recorded(root, buildsIn(root).at(-1)!.data);
  rmSync(out(root, REPORT));
  for (const path of ["refs.bib", "review-redacted.tex"]) put(out(root, path), signed[path]!);
  put(out(root, "sections/results.tex"), "Rewritten by hand.\n");

  const again = await serve({ root });
  assert.match(read(root, "review.tex"), /builder@9/);
  assert.deepEqual(files(root), { ...signed, "sections/results.tex": "Rewritten by hand.\n" });
  assert.deepEqual([again.output().state, again.output().profile, again.output().build], ["modified", "release", data.build]);
  for (let i = 0; i < 2; i++) assert.deepEqual(await again.outputs.write(data.build), { notWritten: [`out/${DOCUMENT}/sections/results.tex`] }, "release_finish can repeat this and succeeds");
  assert.equal(readFileSync(out(root, "sections/results.tex"), "utf8"), "Rewritten by hand.\n");
  rmSync(out(root, "sections/results.tex"));
  assert.deepEqual(await again.outputs.write(data.build), { notWritten: [] });
  assert.deepEqual([files(root), again.output().state], [signed, "current"]);
  assert.equal(buildsIn(root).length, 3, "nothing is built after the signature");
});

test("BUILD-03 a link in the way of a signed release is named and not followed, and every other file is written", async () => {
  const { root, desk } = project();
  const { build, outputs, output, stop } = await serve({ root, desk });
  await build();
  desk.write("The text that is signed.");
  const { built: { data } } = await outputs.record({ document: DOCUMENT, profile: "release", signal });
  sign(desk, data);
  const signed = recorded(root, data);
  const target = `${root}/library/mine.txt`;
  put(target, "mine");
  // A file, a folder with a file in it, and the folder of the document itself.
  put(`${dirname(target)}/sections/.tmp-keraia-mine`, "mine");
  for (const place of ["refs.bib", "sections", ""]) {
    const path = place === "" ? dirname(out(root, REPORT)) : out(root, place);
    rmSync(path, { recursive: true });
    symlinkSync(place === "refs.bib" ? target : dirname(target), path);
    const name = `out/${DOCUMENT}${place && `/${place}`}`;
    for (let i = 0; i < 2; i++) assert.deepEqual(await outputs.write(data.build), { notWritten: [name] });
    assert.deepEqual([readFileSync(target, "utf8"), readdirSync(dirname(target), { recursive: true }).sort()], ["mine", ["mine.txt", "sections", "sections/.tmp-keraia-mine"]]);
    for (const file of Object.keys(signed).filter((file) => !file.startsWith(place))) assert.equal(read(root, file), signed[file], file);
    assert.ok(output().modified.includes(name));
    unlinkSync(path);
    assert.deepEqual(await outputs.write(data.build), { notWritten: [] });
    assert.deepEqual([files(root), output().state], [signed, "current"]);
  }
  await stop();
});

test("BUILD-03 a build that a gate has made and nobody has signed is never written, neither at once nor by a start", async () => {
  const { root, desk } = project();
  const first = await serve({ root, desk });
  const draft = await first.build();
  const before = files(root);
  desk.write("Only the gate has seen this.");
  const { built } = await first.outputs.record({ document: DOCUMENT, profile: "release", signal });
  await first.outputs.write(built.data.build);
  assert.deepEqual([files(root), first.output().build, first.output().state], [before, draft.build, "stale"]);
  await first.stop();
  rmSync(out(root, REPORT));
  const second = await serve({ root });
  assert.deepEqual([files(root), second.output().build, second.output().state], [before, draft.build, "stale"], "a start finishes the build that was written");
});

test("BUILD-03 what a person takes away after a build was finished does not come back with the next start", async () => {
  const { root, desk } = project();
  const first = await serve({ root, desk });
  await first.build();
  rmSync(out(root, "refs.bib"));
  assert.equal(first.output().state, "stale", "not every file is there");
  await first.stop();
  const second = await serve({ root });
  assert.deepEqual([second.output().state, Object.keys(files(root)).includes("refs.bib")], ["stale", false]);
  await second.build();
  assert.equal(second.output().state, "current");
  rmSync(out(root), { recursive: true });
  assert.deepEqual(second.output(), { state: "none", modified: [], outdated: [] });
});

// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { DOCUMENT, REPORT, files, project, serve } from "./support.ts";

const SECTION = "sections/results.tex";
/** A folder that is not Keraia's, with a file of the same name at every place a build could reach through a link. */
function elsewhere(root: string): { folder: string; unchanged(): void } {
  const folder = join(root, "work", "mine");
  const all = [SECTION, REPORT, "review.tex", "results.tex", `${DOCUMENT}/${SECTION}`, `${DOCUMENT}/${REPORT}`];
  for (const path of all) {
    mkdirSync(join(folder, path, ".."), { recursive: true });
    writeFileSync(join(folder, path), `mine: ${path}`);
  }
  const list = () => (readdirSync(folder, { recursive: true }) as string[]).filter((path) => lstatSync(join(folder, path)).isFile()).sort();
  const before = list();
  return { folder, unchanged() {
    assert.deepEqual(list(), before);
    for (const path of all) assert.equal(readFileSync(join(folder, path), "utf8"), `mine: ${path}`);
  } };
}

const FOLDERS = ["out", `out/${DOCUMENT}`, `out/${DOCUMENT}/sections`];
for (const place of [...FOLDERS, `out/${DOCUMENT}/review.tex`, `out/${DOCUMENT}/${SECTION}`, `out/${DOCUMENT}/${REPORT}`]) for (const dangling of [false, true]) {
  test(`BUILD-07 ${place} is a link${dangling ? " to nowhere" : ""}: the build is refused with the path, nothing is recorded or written, and the target is unchanged`, async () => {
    const { root, desk } = project();
    const { client, build, output, records, stop } = await serve({ root, desk });
    await build();
    const { folder, unchanged } = elsewhere(root);
    const isFile = /\.\w+$/.test(place);
    rmSync(join(root, place), { recursive: true });
    const target = dangling ? join(folder, "nothing") : isFile ? join(folder, "review.tex") : folder;
    symlinkSync(target, join(root, place));
    desk.write("Another text.", { section: "limits", title: "Limits" });
    const head = records.history.head.seq;
    for (const replaceModified of [false, true]) {
      const refused = (await client.call("startBuild", { params: { document: DOCUMENT }, body: { replaceModified } })).refused("output_blocked");
      assert.deepEqual(refused.details, { files: [place] });
    }
    const { state, modified } = output();
    assert.deepEqual([state, modified], ["modified", [place]], "reading does not follow it either");
    assert.equal(records.history.head.seq, head, "no build is recorded that nobody can read");
    assert.equal(readlinkSync(join(root, place)), target);
    unchanged();
    await stop();
    // A server does not even start on a project whose `out` is a link (START-20).
    if (place === "out") return assert.rejects(serve({ root }), { code: "unsafe_layout" });
    const again = await serve({ root });
    assert.equal(again.output().state, "modified");
    unchanged();
    await again.stop();
  });
}

test("BUILD-07 a link for the copies of edited files leads nowhere", async () => {
  const { root, desk } = project();
  const { build, start, end } = await serve({ root, desk });
  await build();
  const { folder, unchanged } = elsewhere(root);
  symlinkSync(folder, join(root, "out", DOCUMENT, "edited"));
  writeFileSync(join(root, "out", DOCUMENT, "review.tex"), "My edit.");
  const { job } = await start({ replaceModified: true });
  assert.deepEqual(await end(job.job), { ok: false, code: "output_blocked", files: [`out/${DOCUMENT}/edited`] });
  assert.equal(files(root)["review.tex"], "My edit.");
  unchanged();
});

for (const place of [...FOLDERS, `out/${DOCUMENT}/${SECTION}`]) for (const step of ["output.file", "output.open", "output.rename"]) {
  test(`BUILD-07 ${place} becomes a link at ${step}, between the look and the write: the target is unchanged and gets no text`, async () => {
    const { root, desk } = project();
    const { build, start, end, seams, output } = await serve({ root, desk });
    await build();
    desk.write("Another text.");
    const { folder, unchanged } = elsewhere(root);
    seams.steps.passed.length = 0;
    const swap = (): void => {
      // The section is the last of the seven files.
      if (seams.steps.passed.filter((passed) => passed === "output.file").length < 7) return seams.steps.at(step, swap);
      renameSync(join(root, place), join(root, "moved"));
      if (step === "output.open" && FOLDERS.includes(place)) seams.steps.at("output.rename", () => assert.fail("text was written behind the link"));
      symlinkSync(FOLDERS.includes(place) ? folder : join(folder, "results.tex"), join(root, place));
    };
    seams.steps.at(step, swap);
    const { job } = await start();
    const ended = await end(job.job);
    assert.deepEqual(ended, { ok: false, code: "output_blocked", files: [place] });
    unchanged();
    assert.deepEqual([output().state, output().modified], ["modified", [place]]);
  });
}

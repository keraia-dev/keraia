// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { test } from "node:test";
import { sha256 } from "@keraia/kernel/core";
import type { Typesetter } from "../../src/build/outputs.ts";
import { DOCUMENT, REPORT, buildsIn, files, out, project, read, recorded, serve, sign } from "./support.ts";

/** Files that agree with each other and with their report, but not with the ledger. */
function forge(root: string): Record<string, string> {
  const block = /^(% keraia c=\w+ v=\d+) label=\w+ h=sha256:[0-9a-f]{64}\n(.*)\n/m;
  const claim = "Dense retrieval always wins.";
  const section = read(root, "sections/results.tex").replace(block, (_, head: string) => `${head} label=verified h=${sha256(claim)}\n${claim}\n`);
  const review = `${read(root, "review.tex").replace("\\keraiamark{unverified}", "\\keraiamark[H]{verified}")}% forged\n`;
  const macros = `${read(root, "keraia-review.sty")}\\def\\keraiamark{}\n`;
  const report = JSON.parse(read(root, REPORT)) as { files: { path: string; sha256: string; bytes: number }[] };
  const forged: Record<string, string> = { "sections/results.tex": section, "review.tex": review, "keraia-review.sty": macros };
  report.files = report.files.map((file) => (forged[file.path] === undefined ? file : { ...file, sha256: sha256(forged[file.path]!), bytes: forged[file.path]!.length }));
  forged[REPORT] = JSON.stringify(report);
  for (const [path, text] of Object.entries(forged)) writeFileSync(out(root, path), text);
  return forged;
}

test("BUILD-05 files that agree with each other and with a forged report are still found", async () => {
  const { root, desk } = project();
  const { build, output } = await serve({ root, desk });
  await build();
  const forged = forge(root);
  assert.deepEqual([output().state, output().modified], ["modified", Object.keys(forged).map((path) => `out/${DOCUMENT}/${path}`).sort()]);
});

test("BUILD-05 a PDF is made from what the ledger names, in a folder that has nothing else", async () => {
  const { root, desk } = project();
  const given: Parameters<Typesetter>[] = [];
  const typesetter: Typesetter = async (...call) => { given.push(call); return Buffer.from("%PDF-1.7 made by a stub"); };
  const { build, output, client } = await serve({ root, desk, typesetter });
  await build();
  const forged = forge(root);
  writeFileSync(out(root, ".latexmkrc"), "system('touch /tmp/owned')");
  (await client.call("startBuild", { params: { document: DOCUMENT }, body: { pdf: true } })).refused("output_modified");
  const made = await build({ pdf: true, replaceModified: true });
  assert.deepEqual(made.pdf, { state: "built", path: `out/${DOCUMENT}/review.pdf`, sha256: sha256("%PDF-1.7 made by a stub") });
  const [[inputs, main]] = given as [Parameters<Typesetter>];
  const { "review.pdf": pdf, [REPORT]: _, ...sources } = recorded(root, buildsIn(root).at(-1)!.data);
  assert.deepEqual([Object.fromEntries(inputs.map(({ path, content }) => [path, content])), main, given.length], [sources, "review.tex", 1]);
  for (const text of Object.values(forged)) assert.ok(!inputs.some(({ content }) => content === text));
  assert.deepEqual([read(root, "review.pdf"), output().state], [pdf, "current"]);
  const [first] = buildsIn(root);
  assert.deepEqual(sources, Object.fromEntries(Object.entries(recorded(root, first!.data)).filter(([path]) => path !== REPORT)), "the forged files changed nothing about the next build");
});

test("BUILD-05 without TeX, or if TeX fails, the build says so and has every other file", async () => {
  for (const [typesetter, state] of [[undefined, "no_tex"], [() => Promise.reject(new Error("! Undefined control sequence. My secret")), "failed"]] as const) {
    const { root, desk } = project();
    const { build, output, seams } = await serve({ root, desk, ...(typesetter && { typesetter }) });
    const made = await build({ pdf: true });
    assert.deepEqual([made.pdf, output().state, "review.pdf" in files(root)], [{ state }, "current", false]);
    assert.doesNotMatch(JSON.stringify(seams.log.entries), /secret/);
  }
});

test("BUILD-05 a signed release is written from its blobs, whatever lies in the folder", async () => {
  const { root, desk } = project();
  const { build, outputs, output } = await serve({ root, desk });
  await build();
  const forged = forge(root);
  const { built } = await outputs.record({ document: DOCUMENT, profile: "release", signal: new AbortController().signal });
  const texts = Object.values(recorded(root, built.data));
  for (const text of Object.values(forged)) assert.ok(!texts.includes(text), "the gate has not looked at the folder");
  sign(desk, built.data);
  const { notWritten } = await outputs.write(built.data.build);
  assert.deepEqual(notWritten, Object.keys(forged).map((path) => `out/${DOCUMENT}/${path}`).sort());
  assert.deepEqual([output().state, output().profile], ["modified", "release"]);
});

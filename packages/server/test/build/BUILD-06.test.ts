// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { PERSON } from "../../../kernel/test/document/support/desk.ts";
import { DOCUMENT, REPORT, files, out, project, read, serve } from "./support.ts";

const typesetter = async (sources: readonly { path: string; content: string }[]) => Buffer.from(`%PDF ${sources.map(({ content }) => content).join("\n")}`);
const has = (root: string, text: string) => Object.entries(files(root)).filter(([, content]) => content.includes(text)).map(([path]) => path);

test("BUILD-06 after its claim was rejected nothing in the folder has the text of it, and the old PDF is gone", async () => {
  const { root, desk } = project();
  const claim = desk.write("We are the best of all.", { section: "method", title: "Method" }).lines[1]!.handle!;
  const { build, output } = await serve({ root, desk, typesetter });
  await build({ pdf: true });
  assert.deepEqual(has(root, "the best of all"), [REPORT, "review-redacted.tex", "review.pdf", "review.tex", "sections/method.tex"].filter((path) => path !== REPORT));
  desk.decide(claim, "reject");
  await build();
  // The report names what was removed and why (spec 6.7), and is the only place.
  assert.deepEqual(has(root, "the best of all"), [REPORT]);
  assert.equal("review.pdf" in files(root), false);
  assert.match(read(root, "sections/method.tex"), /% keraia omitted c=\w+ label=rejected/);
  assert.equal(output().state, "current");
});

/** Makes a branch active that left the document before the section was written. */
async function withoutSection(edited: boolean) {
  const { root, desk } = project();
  const { seq } = desk.ledger.head;
  desk.write("We are the best of all.", { section: "method", title: "Method" });
  const server = await serve({ root, desk });
  await server.build();
  assert.match(read(root, "sections/method.tex"), /the best of all/);
  if (edited) writeFileSync(out(root, "sections/method.tex"), "I wrote this.");
  const session = desk.id();
  desk.record({ type: "session.branched", actor: PERSON, session, data: { document: DOCUMENT, parent: desk.session, from: seq } });
  desk.start(session);
  assert.equal(server.output().state, edited ? "modified" : "current", "a branch that nobody has chosen changes nothing");
  desk.record({ type: "document.branch_selected", actor: PERSON, data: { document: DOCUMENT, branch: session } });
  return server;
}

test("BUILD-06 a section that is gone leaves an empty file, so that an \\input of it goes on working", async () => {
  const { root, build, output, stop } = await withoutSection(false);
  assert.equal(output().state, "stale");
  await build();
  assert.deepEqual(has(root, "the best of all"), []);
  assert.match(read(root, "sections/method.tex"), /^% Section method is not in the document any more\..*\n$/);
  assert.deepEqual([output().state, output().modified, output().outdated], ["current", [], []]);
  await stop();
  const again = await serve({ root });
  assert.equal(again.output().state, "current");
  rmSync(out(root, "sections/method.tex"));
  assert.equal(again.output().state, "current", "and nobody needs it");
});

test("BUILD-06 an edited file of a section that is gone is moved aside, after a person has agreed", async () => {
  const { root, client, build, output } = await withoutSection(true);
  const refused = (await client.call("startBuild", { params: { document: DOCUMENT }, body: {} })).refused("output_modified");
  assert.deepEqual(refused.details, { files: [`out/${DOCUMENT}/sections/method.tex`] });
  await build({ replaceModified: true });
  assert.deepEqual(readdirSync(out(root, "edited")).map((name) => readFileSync(out(root, "edited", name), "utf8")), ["I wrote this."]);
  assert.deepEqual(has(root, "the best of all"), []);
  assert.equal(output().state, "current");
});

test("BUILD-06 a build of one target removes the files of the other one", async () => {
  const { root, desk } = project();
  const { build, output } = await serve({ root, desk });
  await build();
  const clean = await build({ targets: ["clean"] });
  const left = Object.keys(files(root));
  assert.deepEqual(left, ["build-report.json", "keraia-unicode.sty", "refs.bib", "sections/limits.tex", "sections/results.tex"]);
  assert.deepEqual([clean.targets, clean.files.map(({ path }) => path).sort()], [["clean"], left.map((path) => `out/${DOCUMENT}/${path}`)]);
  assert.equal(output().state, "current");
  await build({ targets: ["review"] });
  const review = files(root);
  assert.deepEqual(Object.keys(review), ["build-report.json", "keraia-review.sty", "keraia-unicode.sty", "review-redacted.tex", "review.bib", "review.tex", "sections/limits.tex", "sections/results.tex"]);
  assert.doesNotMatch(review["sections/results.tex"]! + review["sections/limits.tex"]!, /keraia c=/);
});

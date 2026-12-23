// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { test } from "node:test";
import { DocumentView, documentModel, documentState, readFrom, render } from "@keraia/kernel/document";
import { BlobStore, foldEvents, hashJson, sha256 } from "@keraia/kernel/core";
import { projectPaths } from "@keraia/kernel/project";
import { ledgerOf } from "../support/project.ts";
import { DOCUMENT, REPORT, buildsIn, files, out, project, recorded, serve } from "./support.ts";

const signal = new AbortController().signal;

test("BUILD-01 the build with a blob for every file is recorded first, and the report is written last", async () => {
  const { root, desk } = project();
  const { build, seams } = await serve({ root, desk });
  const seen: string[] = [];
  seams.steps.at("output.begin", () => {
    const [event] = buildsIn(root);
    assert.ok(Object.values(recorded(root, event!.data)).every((text) => text.length > 0));
    assert.deepEqual(files(root), {});
    seen.push("begin");
  });
  seams.steps.at("output.report", () => {
    const { [REPORT]: _, ...others } = recorded(root, buildsIn(root)[0]!.data);
    assert.deepEqual(files(root), others);
    seen.push("report");
  });
  await build();
  assert.deepEqual(seen, ["begin", "report"]);
  assert.deepEqual(files(root), recorded(root, buildsIn(root)[0]!.data));
});

test("BUILD-01 two builds of one document are written one after the other, each complete, and the later one stays", async () => {
  const { root, desk } = project();
  const { outputs, seams, output } = await serve({ root, desk });
  const record = async () => (await outputs.record({ document: DOCUMENT, profile: "draft", signal })).built;
  const first = await record();
  const held = seams.steps.hold("output.report");
  const writing = outputs.write(first.data.build);
  await held.reached;
  desk.write("Another text.", { section: "limits", title: "Limits" });
  const second = await record();
  const next = outputs.write(second.data.build);
  for (let i = 0; i < 20; i++) await seams.clock.turn();
  const { [REPORT]: _, ...half } = recorded(root, first.data);
  assert.deepEqual(files(root), half, "nothing of the second build before the first one is complete");
  const complete = new Promise<Record<string, string>>((resolve) => { seams.steps.at("output.begin", () => resolve(files(root))); });
  held.release();
  await Promise.all([writing, next]);
  assert.deepEqual(await complete, recorded(root, first.data));
  assert.deepEqual(files(root), recorded(root, second.data));
  assert.match(files(root)["sections/limits.tex"]!, /Another text/);
  await outputs.write(first.data.build);
  assert.deepEqual(files(root), recorded(root, second.data), "an older build does not come back");
  assert.equal(output().state, "current");
});

test("BUILD-01 a build is made from the events before it, also if the document changes while it is stored", async () => {
  const { root, desk } = project();
  const { start, end, seams } = await serve({ root, desk });
  const held = seams.steps.hold("build.stored");
  const { job } = await start();
  await held.reached;
  desk.write("A line that came late.", { section: "limits", title: "Limits" });
  held.release();
  assert.ok((await end(job.job)).ok);
  const events = ledgerOf(root);
  const at = events.findIndex(({ type }) => type === "document.built");
  const { data } = buildsIn(root)[0]!;
  const again = render(documentModel(new DocumentView(foldEvents(events.slice(0, at), documentState), data.branch, readFrom(new BlobStore(projectPaths(root).blobs)))));
  assert.deepEqual(again.files.map(({ path, text }) => [path, sha256(text)]), data.files.map(({ path, content }) => [path, content.sha256]));
  assert.equal(hashJson(again.report), data.report.sha256);
  assert.match(files(root)["sections/limits.tex"]!, /came late/);
  assert.ok(existsSync(out(root, REPORT)));
});

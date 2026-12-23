// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { newProject } from "../support/project.ts";
import { fakeExtractor, handleFor, html, of, paper, startSources } from "./support.ts";

type How = "bare" | "fails" | "same" | "other";

/** A person imports a file without a sandbox. Then it is imported again, each time as `how` says. */
async function imported(...hows: How[]) {
  const root = newProject();
  mkdirSync(join(root, "library"), { recursive: true });
  writeFileSync(join(root, "library/scan.pdf"), `%PDF-1.7\n${paper("Notes on recall")}`);
  let how: How = "bare";
  const plain = fakeExtractor();
  const extractor = fakeExtractor(async (input) => {
    if (how === "fails") return { ok: false, reason: "timeout" };
    const read = await plain.extract(input);
    if (!read.ok) return read;
    if (how === "bare") return { ...read, unsandboxed: true };
    return how === "same" ? read : { ...read, result: { ...read.result, text: read.result.text.replace("Notes", "Votes") } };
  });
  const server = await startSources({ root, extractor: Object.assign(extractor, { isSandboxed: async () => how !== "bare" }) });
  for (const next of ["bare", ...hows] as const) {
    how = next;
    await server.finished((await server.client.call("importLibrary", { body: { from: "folder" } })).ok().job.job);
  }
  return { asked: extractor.asked.length, read: of(server.events, "snapshot.extracted").map(({ data }) => (data.outcome === "ok" ? data.unsandboxed ?? false : data.reason)), tables: of(server.events, "fragments.segmented").length };
}

test("RELEASE-11 a text that was read without a sandbox is marked, and read again as soon as there is one", async () => {
  assert.deepEqual(await imported(), { asked: 1, read: [true], tables: 1 });
  assert.deepEqual(await imported("bare"), { asked: 1, read: [true], tables: 1 }, "nothing would be better the second time");
  assert.deepEqual(await imported("same", "same"), { asked: 2, read: [true, false], tables: 1 }, "it was right, so every passage stays");
  assert.deepEqual(await imported("other"), { asked: 2, read: [true, false], tables: 2 }, "it was not, so its passages are cut anew");
  assert.deepEqual(await imported("fails", "fails"), { asked: 2, read: [true], tables: 1 }, "the text stays, with its mark, and is not tried without end");
});

test("RELEASE-11 a page that a session read without a sandbox is read again in one before the next session cites it", async () => {
  let isBare = true;
  const plain = fakeExtractor();
  const extractor = Object.assign(fakeExtractor(async (input) => { const read = await plain.extract(input); return read.ok && isBare ? { ...read, unsandboxed: true } : read; }), { isSandboxed: async () => !isBare });
  const words = "The authors say that the retriever improves recall on the public questions of that year. ".repeat(8);
  const server = await startSources({ site: () => html(`<p>${words}</p>`, "<title>Notes on recall</title>"), extractor });
  const source = await handleFor(server, "url:https://notes.example.org/page");
  const marks = () => of(server.events, "snapshot.extracted").map(({ data }) => data.outcome === "ok" && data.unsandboxed === true);
  const first = await server.call("web_read", { source });
  assert.deepEqual(marks(), [true]);
  isBare = false;
  const second = await server.call("web_read", { source });
  assert.deepEqual(marks(), [true, false]);
  const passages = (content: string) => [...content.matchAll(/e:[0-9a-z]+/g)].map(([handle]) => handle);
  assert.deepEqual(passages(second.content), passages(first.content), "the passages are the same, so what was said about them stays");
});

// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { createExtractor } from "../../src/outside/extractor.ts";
import { newProject } from "../support/project.ts";
import { type SourceServer, crashed, fakeExtractor, handleFor, library, of, paper, startSources } from "./support.ts";

/** A project with this many PDFs in its library, each about something else. */
function shelf(count: number, root = newProject()): string {
  mkdirSync(join(root, "library"), { recursive: true });
  for (let i = 0; i < count; i++) writeFileSync(join(root, "library", `file-${String(i).padStart(3, "0")}.pdf`), `%PDF-1.7\n${paper(`The ${i}th study of nothing in particular`)}`);
  return root;
}
const importing = async (server: SourceServer): Promise<string> => (await server.client.call("importLibrary", { body: { from: "folder" } })).ok().job.job;
const hashes = (server: SourceServer): string[] => of(server.events, "snapshot.stored").map(({ data }) => data.content.sha256);

describe("SRC-08 a background import against interactive work", () => {
  test("SRC-08 a read during an import of 500 files is not behind them", async () => {
    const { site, papers: [wanted] } = library({ doi: "10.1000/wanted" });
    const held = Promise.withResolvers<void>();
    const reached = Promise.withResolvers<void>();
    const order: string[] = [];
    const server = await startSources({ root: shelf(500), site, realExtractor: (around) => createExtractor(around, async () => ({
      version: "1", workers: {
        close: async () => {},
        async extract(input) {
          const isWanted = new TextDecoder().decode(input.bytes).includes(wanted!.title);
          order.push(isWanted ? "read" : "import");
          if (!isWanted && order.length === 10) { reached.resolve(); await held.promise; }
          return fakeExtractor().extract(input);
        },
      },
    })) });
    const handle = await handleFor(server, `doi:${wanted!.doi}`);
    const job = await importing(server);
    await server.passing(reached.promise);
    // The tenth file does not end before the read has.
    assert.equal((await server.call("read", { source: handle })).output.access, "full_text");
    assert.deepEqual(order.slice(10), ["read"]);
    held.resolve();
    const report = await server.finished(job);
    assert.deepEqual([report.imported, report.refused, new Set(hashes(server)).size], [500, [], 501]);
  });

  test("SRC-08 a session goes first, and an import that has waited half a minute goes before it", async () => {
    const order: { name: string; at: number }[] = [];
    const server = await startSources({ realExtractor: (around) => createExtractor(around, async () => ({
      version: "1", workers: {
        close: async () => {},
        extract: (input) => new Promise((resolve) => {
          order.push({ name: new TextDecoder().decode(input.bytes), at: around.clock.monotonic() });
          around.clock.after(5_000, () => { void fakeExtractor().extract(input).then(resolve); });
        }),
      },
    })) });
    const add = (name: string, background: boolean) => server.core.extractor.extract({ format: "pdf", bytes: new TextEncoder().encode(name), deadlineMs: 60_000, background } as Parameters<typeof server.core.extractor.extract>[0]);
    // Fifty files wait, and there are always more reads than workers.
    const files = Array.from({ length: 50 }, (_, i) => add(`import ${i}`, true));
    const reads = Array.from({ length: 80 }, (_, i) => add(`read ${i}`, false));
    await server.passing(Promise.all(reads));
    const start = order[0]!.at;
    const lastRead = order.findLast(({ name }) => name.startsWith("read"))!.at;
    // Two files were running when the first read came. While reads wait, a file gets one turn each half a minute.
    const turns = order.filter(({ name, at }) => name.startsWith("import") && at > start && at < lastRead).map(({ at }) => at - start);
    const pauses = turns.map((at, i) => at - (turns[i - 1] ?? 0));
    assert.ok(turns.length >= 5, `imports at ${turns.join(", ")}`);
    assert.ok(pauses.every((pause) => pause >= 30_000 && pause <= 36_000), `imports at ${turns.join(", ")}`);
    await server.passing(Promise.all(files));
  });

  test("SRC-08 an import that was killed after twenty files goes on with the next one when it is repeated", async () => {
    const root = shelf(40);
    const first = await startSources({ root });
    let image: string | undefined;
    let files = 0;
    first.core.journal.follow((events) => { files += of(events, "fragments.segmented").length; if (files === 20) image ??= crashed(root); });
    await first.finished(await importing(first));

    const second = await startSources({ root: image! });
    assert.equal(hashes(second).length, 20);
    const report = await second.finished(await importing(second));
    assert.deepEqual([report.imported, second.extractor.asked.length], [20, 20], "twenty were left");
    assert.deepEqual([hashes(second).length, new Set(hashes(second)).size], [40, 40]);
    const third = await second.finished(await importing(second));
    assert.deepEqual([third.imported, second.extractor.asked.length, hashes(second).length], [0, 20, 40]);
  });

  test("SRC-08 bad files are named with their reason and do not stop the others", async () => {
    const root = shelf(3);
    writeFileSync(join(root, "library/broken.pdf"), "%PDF-1.7\nbroken");
    writeFileSync(join(root, "library/page.pdf"), "<html>sign in</html>");
    const server = await startSources({ root, extractor: fakeExtractor(({ bytes }) => (new TextDecoder().decode(bytes).endsWith("broken") ? { ok: false, reason: "crashed" } : undefined)) });
    const report = await server.finished(await importing(server));
    assert.equal(report.imported, 3);
    assert.deepEqual(report.refused, [{ path: "library/page.pdf", reason: "not_pdf" }, { path: "library/broken.pdf", reason: "extraction_failed" }]);
    // Asked for again, it is tried again.
    await server.finished(await importing(server));
    assert.equal(server.extractor.asked.length, 5);
  });

  test("SRC-08 a cancelled import keeps the files it has", async () => {
    const root = shelf(10);
    const reached = Promise.withResolvers<void>();
    const held = Promise.withResolvers<void>();
    const server = await startSources({ root, extractor: fakeExtractor((_, count) => { if (count === 4) { reached.resolve(); return held.promise.then(() => ({ ok: false as const, reason: "crashed" as const })); } return undefined; }) });
    const job = await importing(server);
    await server.passing(reached.promise);
    const end = assert.rejects(server.finished(job));
    assert.equal(server.core.jobs.cancel(job), "asked");
    held.resolve();
    await end;
    assert.equal(of(server.events, "fragments.segmented").length, 3);
    assert.equal(server.extractor.asked.length, 4);
  });

  test("SRC-08 an import asks for workers as the background, and a read does not", async () => {
    const { site, papers: [wanted] } = library({ doi: "10.1000/wanted" });
    const classes: string[] = [];
    const server = await startSources({ root: shelf(2), site, extractor: fakeExtractor((input) => { classes.push((input as { background?: boolean }).background ? "background" : "session"); return undefined; }) });
    await server.finished(await importing(server));
    await server.call("read", { source: await handleFor(server, `doi:${wanted!.doi}`) });
    assert.deepEqual(classes, ["background", "background", "session"]);
  });
});

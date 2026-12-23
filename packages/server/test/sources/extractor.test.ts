// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { SourceExtractor } from "@keraia/host/sources";
import { createExtractor } from "../../src/outside/extractor.ts";
import { fakeExtractor, filesIn, handleFor, html, of, startSources } from "./support.ts";

/** Needs `py/` as the tests of packages/workers do: without it this fails and is not skipped. */
describe("the extractor of the server", () => {
  test("reads a page with the real workers, starts them when they are needed, and ends with the server", async () => {
    const words = "The authors say that the retriever improves recall on the public questions of that year. ".repeat(8);
    const server = await startSources({ site: () => html(`<article><h1>Notes on recall</h1><p>${words}</p></article>`, "<title>Notes on recall</title>"), realExtractor: (around) => createExtractor(around) });
    const { content, output } = await server.call("web_read", { source: await handleFor(server, "url:https://notes.example.org/page") });
    assert.equal(output.access, "full_text", content);
    assert.match(content, /"Notes on recall"[\s\S]*improves recall on the public questions/);
    const { name, version } = (await (server.core.extractor as SourceExtractor).identity!())!;
    assert.ok(name === "keraia-workers" && version !== "");
    await server.stop();
    assert.deepEqual(filesIn(server.root, ".keraia/index").filter((path) => path.includes("/extracting/")), [], "no mark of a crash");
  });

  test("SRC-06 a result that the kernel cannot divide is a failed extraction, and no fault of the server", async () => {
    const plain = fakeExtractor();
    const extractor = fakeExtractor(async (input) => {
      const read = await plain.extract(input);
      return read.ok ? { ...read, result: { ...read.result, sections: [{ start: 0, end: 5, label: "\u001b[2J", kind: "other" }] } } : read;
    });
    const server = await startSources({ site: () => html(`<p>${"The retriever improves recall. ".repeat(20)}</p>`, "<title>Notes</title>"), extractor });
    const source = await handleFor(server, "url:https://notes.example.org/page");
    await assert.rejects(server.call("web_read", { source }), { name: "ToolFailed", content: /no text could be taken out of it \(invalid_output\)/ });
    assert.deepEqual(of(server.events, "snapshot.extracted").map(({ data }) => "reason" in data && data.reason), ["invalid_output"]);
  });

  test("SRC-06 as long as nothing can read documents health says so, and not the log alone", async () => {
    let state: "missing" | "broken" | "well" = "missing";
    const server = await startSources({ realExtractor: (around) => createExtractor(around, async () => (state === "missing" ? undefined : { version: "1", workers: { extract: async () => ({ ok: false, reason: state === "broken" ? "worker_unavailable" : "unsupported" }), close: async () => {} } })) });
    const read = async (next: typeof state) => {
      state = next;
      server.seams.clock.advance(60_000);
      await server.core.extractor.extract({ format: "html", bytes: new Uint8Array(1), deadlineMs: 1_000 });
      return (await server.client.call("getHealth")).ok().status.warnings.some(({ code }) => code === "worker_unavailable");
    };
    assert.deepEqual([await read("missing"), await read("broken"), await read("well")], [true, true, false]);
  });
});

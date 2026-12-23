// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { gzipSync } from "node:zlib";
import { type Reply, filesIn, handleFor, html, of, openCopies, paper, registries, saysNo, startSources } from "./support.ts";
import { FakeRegistries } from "../../../kernel/test/support/registry.ts";

const PAGE = "https://slow.example.org/page";
/** 200 MB of zeros in 200 kB. */
const BOMB = gzipSync(new Uint8Array(200_000_000));

/** A byte whenever somebody asks for one, and never an end. */
async function* trickle(): AsyncGenerator<Uint8Array> {
  for (;;) {
    await new Promise((resolve) => { setTimeout(resolve, 5); });
    yield Uint8Array.of(97);
  }
}

const FAULTS: [name: string, reply: () => Reply, reason: "timeout" | "network_refused", says: RegExp][] = [
  ["trickles without an end", () => ({ type: "text/html", body: trickle() }), "timeout", /did not arrive in time/],
  ["expands to 200 MB", () => ({ type: "text/html", body: BOMB, headers: { "content-encoding": "gzip" } }), "network_refused", /too_large/],
  ["says that it is larger than the limit", () => ({ type: "text/html", body: "x", headers: { "content-length": "10000001" } }), "network_refused", /too_large/],
  ["is shorter than it says", () => ({ type: "text/html", body: "<p>half", headers: { "content-length": "5000" } }), "network_refused", /truncated/],
  ["is longer than it says", () => ({ type: "text/html", body: "<p>twice as much", headers: { "content-length": "3" } }), "network_refused", /truncated/],
];

describe("SRC-04 trickling and expanding answers", () => {
  for (const [name, reply, reason, says] of FAULTS) {
    test(`SRC-04 a page that ${name} is refused with its reason, and nothing of it stays`, async () => {
      const server = await startSources({ site: reply, pageTimeoutMs: 400 });
      const handle = await handleFor(server, `url:${PAGE}`);
      const files = filesIn(server.root, ".keraia/blobs");
      const events = server.events.length;
      await assert.rejects(server.call("web_read", { source: handle }), saysNo(reason, says));
      assert.deepEqual(filesIn(server.root, ".keraia/blobs"), files, "no blob and no temporary file");
      assert.equal(server.events.length, events);
      assert.equal(server.extractor.asked.length, 0);
    });
  }

  test("SRC-04 a full text that expands is passed over for the next copy", async () => {
    const work = { title: "Dense retrieval for open questions", authors: ["Ada Doe"], year: 2020, venue: "Journal of Tests", doi: "10.1000/dense", openalex: { published: true } };
    const [bad, good] = ["https://bomb.example.org/a.pdf", "https://repo.example.org/a.pdf"];
    const server = await startSources({ site: registries(new FakeRegistries(work), (url) => (url.includes("select=") && url.includes("openalex") ? openCopies(work.doi, bad, good)
      : url === bad ? { type: "application/pdf", body: BOMB, headers: { "content-encoding": "gzip" } }
      : url === good ? { type: "application/pdf", body: `%PDF-1.7\n${paper(work.title)}` } : undefined)) });
    const { output } = await server.call("read", { source: await handleFor(server, "doi:10.1000/dense") });
    assert.equal(output.access, "full_text");
    assert.equal(server.net.count(bad), 1, "asked once");
    const [stored] = of(server.events, "snapshot.stored");
    assert.equal(stored!.data.finalUrl, good);
    assert.deepEqual(stored!.data.attempts.filter(({ fetch: { url } }) => url === bad || url === good).map(({ fetch }) => (fetch.outcome === "undetermined" ? fetch.reason : fetch.outcome)), ["too_large", "ok"]);
  });

  test("SRC-04 a host that does not answer holds up nobody but its own reader", async () => {
    const server = await startSources({ site: (url) => (url === PAGE ? { type: "text/html", body: trickle() } : html(`<p>${"Words of the other page. ".repeat(20)}</p>`)) });
    const [slow, quick] = [await handleFor(server, `url:${PAGE}`), await handleFor(server, "url:https://quick.example.net/page")];
    const stop = new AbortController();
    let isOver = false;
    const waiting = assert.rejects(server.call("web_read", { source: slow }, { signal: stop.signal })).finally(() => { isOver = true; });
    const { content } = await server.call("web_read", { source: quick });
    assert.match(content, /Words of the other page/);
    assert.equal(isOver, false, "the first one still waits");
    stop.abort(new Error("the turn was stopped"));
    await waiting;
  });
});

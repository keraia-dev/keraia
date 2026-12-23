// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { test } from "node:test";
import type { Handle, NewEvent } from "@keraia/schema";
import { pageOfSource, webAddress } from "../../src/read/web.ts";
import { KERNEL } from "./events.ts";
import { Desk, serve } from "./support.ts";

/** What comes in, and what a client may show of it. */
const ADDRESSES: readonly [given: string, url?: string, host?: string][] = [
  ["https://doi.org/10.1000/x", "https://doi.org/10.1000/x", "doi.org"],
  ["HTTP://Example.ORG", "http://example.org/", "example.org"],
  ["https://example.org:8443/a?b=c#d", "https://example.org:8443/a?b=c#d", "example.org"],
  // Looks like doi.org and leads elsewhere.
  ["https://doi.org@evil.example.org/"], ["https://doi.org:secret@evil.example.org/"], ["https://:x@evil.example.org/"],
  // Cyrillic letters that look like Latin ones: the host is shown as it is asked for.
  ["https://dоi.org/10.1000/x", "https://xn--di-fmc.org/10.1000/x", "xn--di-fmc.org"],
  ["https://example.org/тест", "https://example.org/%D1%82%D0%B5%D1%81%D1%82", "example.org"],
  ["javascript:alert(1)"], ["JaVaScRiPt:alert(1)"], ["file:///etc/passwd"], ["data:text/html,<b>x</b>"], ["vscode://file/etc"], ["x-apple.systempreferences:"], ["ftp://example.org/a"],
  ["https://example.org/a\nb"], ["https://exam\tple.org/"], [" https://example.org/"], ["https://example.org/\u001b]8;;"], ["java\nscript:alert(1)"],
  ["https://example.org/\u202egnp.exe", "https://example.org/%E2%80%AEgnp.exe", "example.org"],
  ["https://"], ["//example.org/a"], ["example.org"], [""], [`https://example.org/${"a".repeat(2_048)}`], [`https://example.org/${"я".repeat(400)}`],
];

test("READ-10 an address is shown only as the parser writes it, with its host, or not at all", () => {
  for (const [given, url, host] of ADDRESSES) assert.deepEqual(webAddress(given), url === undefined ? undefined : { url, host }, JSON.stringify(given));
});

test("READ-10 the page of a work is made from its ID, and no ID leads to another host", () => {
  const PAGES: readonly [string, string][] = [
    ["doi:10.1000/x", "doi.org"], ["doi:10.1000/x?a=b#c", "doi.org"], ["doi:10.1000/<img src=x>", "doi.org"], ["arxiv:2001.00001v2", "arxiv.org"], ["openalex:W1", "openalex.org"], ["acl:2020.emnlp-main.550", "aclanthology.org"],
  ];
  for (const [id, host] of PAGES) assert.equal(pageOfSource(id as never)?.host, host, id);
  assert.equal(pageOfSource("doi:10.1000/x?a=b#c" as never)?.url, "https://doi.org/10.1000/x%3Fa=b%23c");
  assert.equal(pageOfSource("isbn:9780000000000" as never), undefined);
  assert.equal(pageOfSource("url:https://doi.org@evil.example.org/" as never), undefined);
});

/** Every value under a name, wherever it is. */
function valuesOf(value: unknown, name: string): unknown[] {
  if (typeof value !== "object" || value === null) return [];
  return Object.entries(value).flatMap(([key, inner]) => [...(key === name ? [inner] : []), ...valuesOf(inner, name)]);
}

test("READ-10 a search keeps every result, and its address only if it is safe", async () => {
  const desk = new Desk();
  const session = desk.session;
  const trace = desk.id();
  desk.paper({ text: "A page.", id: "url:https://example.org/p", origin: "web" });
  const server = await serve(desk);
  const found = ADDRESSES.map(([url]) => url).filter((url) => url !== "");
  await server.record(
    { type: "search.performed", actor: KERNEL, session, data: { trace, query: "addresses", registries: ["web:stub"], filters: {}, results: [{ registry: "web:stub", count: found.length, ids: [] }], responses: [] } },
    { type: "handle.issued", actor: KERNEL, session, data: { handle: "q:zzzz0", target: { kind: "search", trace } } },
    ...found.map((url, i): NewEvent => ({ type: "handle.issued", actor: KERNEL, session, data: { handle: `s:000${"0123456789abcdefghjkmnpqrstvwxyz"[i >> 4]}${"0123456789abcdefghjkmnpqrstvwxyz"[i & 15]}` as Handle, target: { kind: "web", id: `url:https://example.org/${i}`, url, via: "search" } } })),
  );
  const { client } = server;
  const search = (await client.call("getSearch", { params: { trace } })).ok();
  assert.equal(search.results.length, found.length, "a result is never lost, only its address");
  for (const [i, result] of search.results.entries()) {
    const [, url, host] = ADDRESSES.find(([given]) => given === found[i])!;
    assert.deepEqual([result.url, result.host], [url, host], JSON.stringify(found[i]));
  }
  const bodies = [search, (await client.call("listSources")).ok(), (await client.call("getSource", { params: { source: "url:https://example.org/p" } })).ok()];
  const urls = valuesOf(bodies, "url");
  assert.ok(urls.length > 0);
  for (const url of urls) assert.match(url as string, /^https?:\/\/[^@/]+\//);
});

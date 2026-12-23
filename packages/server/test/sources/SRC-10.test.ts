// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { type Server, createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, test } from "node:test";
import { type Transport, createHttpTransport } from "@keraia/kernel/net";
import { DOCUMENT, type SourceServer, fakeNet, filesIn, handleFor, html, of, saysNo, startSources } from "./support.ts";

/** Stands for this server on a TCP port, or for any other service of the machine. Whoever connects is counted. */
let connections = 0;
let service: Server;
let port = 0;
before(async () => {
  service = createServer((_, response) => { response.setHeader("content-type", "text/html").end("<p>The model wrote this. ".repeat(50)); });
  service.on("connection", () => { connections++; });
  await new Promise<void>((resolve) => { service.listen(0, "127.0.0.1", resolve); });
  port = (service.address() as AddressInfo).port;
});
after(() => { service.close(); });

const PUBLIC = "93.184.215.14";
const NAMES: Record<string, string[]> = {
  "inside.example.org": ["127.0.0.1"], "half.example.org": [PUBLIC, "127.0.0.1"], "mapped.example.org": ["::ffff:127.0.0.1"], "nat64.example.org": ["64:ff9b::7f00:1"], "lan.example.org": ["192.168.1.10"], "cloud.example.org": ["169.254.169.254"], "zero.example.org": ["0.0.0.0"],
};
/** As the resolver of a machine answers for them. */
const LOCAL: Record<string, string[]> = { localhost: ["127.0.0.1", "::1"], "keraia.localhost": ["127.0.0.1"], "printer.local": ["192.168.1.20"] };
const LITERALS = (): string[] => [
  `http://127.0.0.1:${port}/v1/documents/x`, `http://0.0.0.0:${port}/`, `http://[::1]:${port}/`, `http://[::ffff:127.0.0.1]:${port}/`, `http://2130706433:${port}/`, `http://0x7f000001:${port}/`, `http://0177.0.0.1:${port}/`, `http://127.1:${port}/`,
  "http://127.0.0.1/", "http://[64:ff9b::7f00:1]/", "http://10.0.0.1/", "http://169.254.169.254/latest/meta-data/", "http://localhost/", `http://localhost:${port}/`, "http://keraia.localhost/", "http://printer.local/",
];

/** Public names have pages here. What leads into this machine really connects, and nothing ever goes further than that. */
const real = createHttpTransport();
const isHere = (address: string): boolean => /^(?:127\.|0\.0\.0\.0$|::1$|::ffff:(?:127\.|7f))/.test(address);
const beyond: string[] = [];
async function start(site: Parameters<typeof fakeNet>[0]): Promise<SourceServer> {
  const net = fakeNet(site);
  const transport: Transport = (request) => {
    if (request.address === PUBLIC) return net.transport(request);
    if (isHere(request.address)) return real(request);
    beyond.push(request.address);
    throw new Error(`a connection to ${request.address}`);
  };
  return startSources({ net: { ...net, transport }, resolve: async (host) => NAMES[host] ?? LOCAL[host] ?? [PUBLIC] });
}

async function refusesToRead(server: SourceServer, url: string, says = /may not be opened|not public|http_status/): Promise<void> {
  const source = await handleFor(server, `url:${url}`);
  const [events, files] = [server.events.length, filesIn(server.root, ".keraia/blobs")];
  await assert.rejects(server.call("web_read", { source }), saysNo("network_refused", says), url);
  assert.equal(server.events.length, events, `${url}: nothing is recorded`);
  assert.deepEqual(filesIn(server.root, ".keraia/blobs"), files, `${url}: nothing is stored`);
  assert.deepEqual([connections, beyond], [0, []], url);
}

describe("SRC-10 the server fetches from itself", () => {
  test("SRC-10 the service that would count a connection does count one", async () => {
    await (await fetch(`http://127.0.0.1:${port}/`)).text();
    assert.equal(connections, 1);
    connections = 0;
  });

  test("SRC-10 a person who hands over an address inside is told which one it is, and no handle is made", async () => {
    const server = await start(() => html("<p>x</p>"));
    const urls = [...LITERALS(), "https://fine.example.org/page"];
    const { results } = (await server.client.call("addWebUrls", { body: { document: DOCUMENT, urls } })).ok();
    assert.deepEqual(results.map(({ url, accepted, reason }) => [url, accepted, reason]), [...LITERALS().map((url) => [url, false, "address_not_public"]), ["https://fine.example.org/page", true, undefined]]);
    assert.deepEqual(of(server.events, "handle.issued").map(({ data }) => "id" in data.target && data.target.id), ["url:https://fine.example.org/page"]);
    assert.deepEqual([server.net.requests.length, connections], [0, 0], "nothing is fetched here at all");
  });

  test("SRC-10 a page under such an address is not read, whoever has made a handle for it", async () => {
    const server = await start(() => undefined);
    for (const url of LITERALS()) await refusesToRead(server, new URL(url).href);
  });

  test("SRC-10 a name that leads inside, wholly or with one of its addresses, is refused before a connection", async () => {
    const server = await start(() => html("<p>public</p>"));
    for (const name of Object.keys(NAMES)) await refusesToRead(server, `http://${name}/`, /leads to an address that is not public/);
    assert.equal(server.net.requests.length, 0);
  });

  test("SRC-10 a public page that redirects inside is refused at the redirect", async () => {
    const targets = [...LITERALS(), ...Object.keys(NAMES).map((name) => `http://${name}/`)];
    const server = await start((url) => ({ location: targets[Number(new URL(url).searchParams.get("n"))]! }));
    for (const n of targets.keys()) await refusesToRead(server, `https://fine.example.org/go?n=${n}`);
    assert.equal(server.net.requests.length, targets.length, "each time the public page and nothing after it");
  });

  test("SRC-10 a link of a page that leads inside gets no handle", async () => {
    const server = await start(() => html(`<p>${"Words of a page. ".repeat(30)}</p>${LITERALS().map((url) => `<a href="${url}">Inside</a>`).join("")}<a href="https://other.example.org/next">Outside</a>`));
    const { output } = await server.call("web_read", { source: await handleFor(server, "url:https://fine.example.org/page") });
    assert.equal(output.links.length, 1);
    const web = of(server.events, "handle.issued").flatMap(({ data }) => (data.target.kind === "web" ? [data.target.url] : []));
    assert.deepEqual(web, ["https://fine.example.org/page", "https://other.example.org/next"]);
  });
});

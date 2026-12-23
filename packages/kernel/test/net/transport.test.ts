// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { type RequestListener, type Server, createServer } from "node:http";
import { createServer as createTlsServer } from "node:https";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { createHttpTransport } from "../../src/net/index.ts";
import { FakeWeb } from "../support/net.ts";

// The real transport against real sockets: pinning cannot be shown with a fake one.
const tls = join(import.meta.dirname, "../fixtures/tls");
const cert = readFileSync(join(tls, "cert.pem"), "utf8");

describe("http transport", () => {
  let plain: Server;
  let secure: Server;
  const seen: { host: string | undefined; url: string | undefined }[] = [];
  const port = (server: Server) => (server.address() as AddressInfo).port;
  const signal = AbortSignal.timeout(30_000);

  before(async () => {
    const answer: RequestListener = (request, response) => {
      seen.push({ host: request.headers.host, url: request.url });
      response.writeHead(200, { "content-type": "text/plain" });
      response.end("hello");
    };
    plain = createServer(answer).listen(0, "127.0.0.1");
    secure = createTlsServer({ cert, key: readFileSync(join(tls, "key.pem")) }, answer).listen(0, "127.0.0.1");
    await Promise.all([once(plain, "listening"), once(secure, "listening")]);
  });
  after(() => { plain.close(); secure.close(); });

  const read = async (body: AsyncIterable<Uint8Array>) => {
    const parts: Uint8Array[] = [];
    for await (const part of body) parts.push(part);
    return Buffer.concat(parts).toString();
  };

  test("connects to the given address and names the host of the URL", async () => {
    // keraia.test does not exist in any DNS, so an answer proves that the name was not resolved again.
    const url = new URL(`http://keraia.test:${port(plain)}/path?q=1`);
    const response = await createHttpTransport()({ url, address: "127.0.0.1", headers: {}, signal });
    assert.equal(response.status, 200);
    assert.equal(response.headers["content-type"], "text/plain");
    assert.equal(await read(response.body), "hello");
    assert.deepEqual(seen.at(-1), { host: `keraia.test:${port(plain)}`, url: "/path?q=1" });
  });

  test("checks the certificate against the host of the URL, not against the address", async () => {
    const transport = createHttpTransport({ ca: cert });
    const request = (host: string) => transport({ url: new URL(`https://${host}:${port(secure)}/`), address: "127.0.0.1", headers: {}, signal });
    assert.equal(await read((await request("keraia.test")).body), "hello");
    await assert.rejects(request("other.test"), { code: "ERR_TLS_CERT_ALTNAME_INVALID" });
    await assert.rejects(createHttpTransport()({ url: new URL(`https://keraia.test:${port(secure)}/`), address: "127.0.0.1", headers: {}, signal }), "a self-signed certificate is not trusted");
  });

  test("environment switches that weaken TLS have no effect", async () => {
    process.env["NODE_TLS_REJECT_UNAUTHORIZED"] = "0";
    try {
      await assert.rejects(createHttpTransport()({ url: new URL(`https://keraia.test:${port(secure)}/`), address: "127.0.0.1", headers: {}, signal }));
    } finally {
      delete process.env["NODE_TLS_REJECT_UNAUTHORIZED"];
    }
  });

  test("works end to end behind the guard", async () => {
    const origin = `http://keraia.test:${port(plain)}`;
    const web = new FakeWeb();
    web.dns.set("keraia.test", ["127.0.0.1"]);
    const outcome = await web.net({ transport: createHttpTransport() }).fetch(`${origin}/x`, { store: { class: "public" }, trustedOrigin: origin });
    assert.ok(outcome.outcome === "ok");
    assert.equal(new TextDecoder().decode(outcome.bytes), "hello");
  });

  test("a server that stalls or is cut off does not leave the caller hanging", async () => {
    const stalling = createServer((_, response) => { response.writeHead(200, { "content-length": "100" }); response.write("abc"); }).listen(0, "127.0.0.1");
    await once(stalling, "listening");
    const origin = `http://127.0.0.1:${port(stalling)}`;
    const outcome = await new FakeWeb().net({ transport: createHttpTransport() }).fetch(`${origin}/`, { store: { class: "public" }, trustedOrigin: origin, timeoutMs: 300 });
    assert.equal(outcome.outcome === "undetermined" && outcome.reason, "timeout");
    stalling.closeAllConnections();
    stalling.close();
  });
});

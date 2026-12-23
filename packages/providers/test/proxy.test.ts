// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import { describe, test } from "node:test";
import { isThisComputer } from "../src/http.ts";

/** What the child got, and what came to the proxy that its environment names. */
async function behindProxy(more: Record<string, string> = {}): Promise<{ results: Record<string, string>; paths: string[]; proxied: string[] }> {
  const proxied: string[] = [];
  const proxy = createServer((request, response) => { proxied.push(new URL(request.url!).host); response.writeHead(502).end(); });
  proxy.on("connect", (request, socket) => { proxied.push(request.url!); socket.end("HTTP/1.1 502 Bad Gateway\r\n\r\n"); });
  await new Promise<void>((done) => { proxy.listen(0, "127.0.0.1", done); });
  const address = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`;
  try {
    const env = { PATH: process.env["PATH"], HOME: process.env["HOME"], TMPDIR: process.env["TMPDIR"], HTTP_PROXY: address, http_proxy: address, HTTPS_PROXY: address, https_proxy: address, ...more };
    const child = spawn(process.execPath, [join(import.meta.dirname, "support/behind-a-proxy.ts")], { env, stdio: ["ignore", "pipe", "inherit"] });
    return { ...JSON.parse(await text(child.stdout)) as { results: Record<string, string>; paths: string[] }, proxied };
  } finally {
    proxy.closeAllConnections();
    proxy.close();
  }
}

describe("a proxy in the environment", () => {
  // Bun sends requests to 127.0.0.1 through it as well unless it is told not to.
  test("never sees a request to a server on this computer, through any adapter, and still sees all others", async () => {
    const { results, paths, proxied } = await behindProxy();
    const { "models.invalid": elsewhere, "localhost.models.invalid": pretender, "127.0.0.1.models.invalid": another, ...local } = results;
    assert.deepEqual([...new Set(Object.values(local))], ["418"], JSON.stringify(local));
    assert.equal(paths.length, 4 + 5 + 1 + 4 + 1);
    // Whatever its name begins with, a host elsewhere is one.
    assert.deepEqual([elsewhere, pretender, another], ["502", "502", "502"]);
    assert.deepEqual(proxied, ["models.invalid", "localhost.models.invalid", "127.0.0.1.models.invalid"]);
  });

  test("is left out for the hosts that NO_PROXY names, as before", async () => {
    const { results, proxied } = await behindProxy({ NO_PROXY: "localhost.models.invalid", no_proxy: "localhost.models.invalid" });
    assert.deepEqual(proxied, ["models.invalid", "127.0.0.1.models.invalid"]);
    assert.equal(results["localhost.models.invalid"], "transport");
  });

  test("this computer is told by the address, in every spelling of it, and not by what a name leads to", () => {
    const here = ["http://localhost", "http://LocalHost.:8080/v1", "http://models.localhost/v1", "http://127.0.0.1:11434/v1", "http://127.1", "http://127.255.0.3", "http://0x7f.1", "http://2130706433", "http://0177.0.0.1", "http://[::1]:1234", "http://[0:0:0:0:0:0:0:1]", "http://[::ffff:127.0.0.1]", "http://[::ffff:7f01:2]"];
    const elsewhere = ["https://api.openai.com/v1", "http://192.168.1.5:11434", "http://localhost.example.org", "http://127.0.0.1.example.org", "http://mylocalhost", "http://128.0.0.1", "http://[::ffff:128.0.0.1]", "http://[2001:db8::7f00:1]", "http://127.0.0.1@example.org/"];
    assert.deepEqual([...here, ...elsewhere].filter((address) => isThisComputer(new URL(address))), here);
  });
});

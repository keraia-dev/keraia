// SPDX-License-Identifier: AGPL-3.0-only

// Stands in for the servers of the vendors, so that the installed clients can be tried on the way
// they go in real life: a proxy on this machine, with a certificate made for the occasion that only
// the client under test is told to trust. Nothing leaves the machine.

import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { type IncomingHttpHeaders, createServer } from "node:http";
import { createServer as createSecureServer } from "node:https";
import { type AddressInfo, connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Confinement } from "../../src/cli/confine.ts";
import { type Answer, json } from "./server.ts";

export interface Hit {
  host: string;
  path: string;
  method: string;
  headers: IncomingHttpHeaders;
  body: string;
}
/** Answers a request, or returns nothing for what the vendor would not know: 404. */
export type Reply = (hit: Hit) => Answer | undefined;

export interface Vendor extends AsyncDisposable {
  /** For the client: where the proxy is and what to trust. */
  env: Record<string, string>;
  /** Without this the client could not reach it: nothing on this machine is open to it. */
  confinement: Confinement;
  hits: Hit[];
}

const HOSTS = ["anthropic.com", "claude.ai", "claude.com", "openai.com", "chatgpt.com"].flatMap((host) => [`DNS:${host}`, `DNS:*.${host}`]);
const CONFIG = `[req]
distinguished_name = name
[name]
[authority]
basicConstraints = critical, CA:TRUE
keyUsage = critical, keyCertSign
[server]
basicConstraints = CA:FALSE
extendedKeyUsage = serverAuth
subjectAltName = ${HOSTS.join(", ")}
`;

export const hasOpenssl = () => spawnSync("openssl", ["version"]).status === 0;

function makeCertificates(directory: string): void {
  writeFileSync(join(directory, "openssl.cnf"), CONFIG);
  const key = (name: string) => ["-newkey", "rsa:2048", "-nodes", "-keyout", `${name}.key`, "-subj", `/CN=keraia test ${name}`, "-config", "openssl.cnf"];
  for (const args of [
    ["req", "-x509", ...key("authority"), "-extensions", "authority", "-days", "2", "-out", "authority.pem"],
    ["req", ...key("server"), "-out", "server.csr"],
    ["x509", "-req", "-in", "server.csr", "-CA", "authority.pem", "-CAkey", "authority.key", "-set_serial", "2", "-days", "2", "-extfile", "openssl.cnf", "-extensions", "server", "-out", "server.pem"],
  ]) {
    const { status, stderr } = spawnSync("openssl", args, { cwd: directory, encoding: "utf8" });
    if (status !== 0) throw new Error(`openssl ${args[0]}: ${stderr}`);
  }
}

export async function vendor(reply: Reply): Promise<Vendor> {
  const directory = mkdtempSync(join(tmpdir(), "keraia-test-vendor-"));
  makeCertificates(directory);
  const hits: Hit[] = [];
  const secure = createSecureServer({ key: readFileSync(join(directory, "server.key")), cert: readFileSync(join(directory, "server.pem")) }, (request, response) => {
    let body = "";
    request.setEncoding("utf8").on("data", (text: string) => { body += text; }).on("end", () => {
      const hit: Hit = { host: request.headers.host ?? "", path: request.url ?? "", method: request.method ?? "", headers: request.headers, body };
      hits.push(hit);
      (reply(hit) ?? json(404, {}))(response, { path: hit.path, headers: hit.headers, body: {} });
    });
  });
  await new Promise<void>((done) => secure.listen(0, "127.0.0.1", done));
  // Whatever host a client asks for, it gets the one server above.
  const proxy = createServer((_, response) => { response.writeHead(502).end(); });
  proxy.on("connect", (_, socket, head) => {
    const inner = connect((secure.address() as AddressInfo).port, "127.0.0.1", () => {
      socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      inner.write(head);
      inner.pipe(socket).pipe(inner);
    });
    inner.on("error", () => socket.destroy());
    socket.on("error", () => inner.destroy());
  });
  await new Promise<void>((done) => proxy.listen(0, "127.0.0.1", done));
  const authority = join(directory, "authority.pem");
  return {
    hits, confinement: { open: { ports: [(proxy.address() as AddressInfo).port] } }, env: { HTTPS_PROXY: `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`, NODE_EXTRA_CA_CERTS: authority, SSL_CERT_FILE: authority },
    async [Symbol.asyncDispose]() {
      for (const server of [proxy, secure]) {
        server.closeAllConnections();
        server.close();
      }
      rmSync(directory, { recursive: true, force: true });
    },
  };
}

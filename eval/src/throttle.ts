// SPDX-License-Identifier: AGPL-3.0-only

import { type Server, connect, createServer } from "node:net";

/** Milliseconds between two pieces that a client sends to a host. arXiv allows one request in three seconds. */
const SPACING: Readonly<Record<string, number>> = { "export.arxiv.org": 3100, "arxiv.org": 3100 };

/**
 * A tunnel for a program that asks a registry faster than the registry allows and has no setting for it. It
 * reads nothing: it holds back what goes to the hosts above, where a request is one piece, and passes on the rest.
 */
export function startThrottle(spacings = SPACING): Promise<{ url: string; stop(): void }> {
  const free = new Map<string, number>();
  const server: Server = createServer((client) => {
    client.on("error", () => client.destroy());
    client.once("data", (head) => {
      const [, host, port] = /^CONNECT ([\w.-]+):(\d+) HTTP\/1\.[01]\r\n/.exec(head.toString("latin1")) ?? [];
      if (host === undefined) { client.end("HTTP/1.1 405 Method Not Allowed\r\n\r\n"); return; }
      const upstream = connect(Number(port), host, () => client.write("HTTP/1.1 200 Connection Established\r\n\r\n"));
      const spacing = spacings[host] ?? 0;
      upstream.on("error", () => client.destroy()).on("close", () => client.destroy()).on("data", (data) => client.write(data));
      client.on("close", () => upstream.destroy()).on("data", (data) => {
        const at = Math.max(Date.now(), free.get(host) ?? 0);
        free.set(host, at + spacing);
        if (at <= Date.now()) upstream.write(data); else setTimeout(() => upstream.write(data), at - Date.now());
      });
    });
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject).listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (address === null || typeof address === "string") throw new Error("no port");
      resolve({ url: `http://127.0.0.1:${address.port}`, stop: () => server.close() });
    });
  });
}

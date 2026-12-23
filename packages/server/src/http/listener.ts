// SPDX-License-Identifier: AGPL-3.0-only

// The only file that opens a listener (architecture test), always with an address: without one Bun listens on every
// interface of the machine.

import { networkInterfaces } from "node:os";
import { StartError } from "../codes.ts";

export interface Listener {
  /** Refuses new connections and resolves when every answer has left. Removes the socket. */
  close(): Promise<void>;
}

export interface ListenerOptions {
  /** Bun refuses larger bodies by itself, with 413 and no body, and closes: who is still sending may miss it. The limit of an operation is checked later. */
  readonly maxBodyBytes: number;
  /** A connection on which nothing moved for so long is closed. */
  readonly idleSeconds: number;
  handle(request: Request): Promise<Response>;
  /** `handle` has failed, or Bun itself. */
  failed(error: unknown): Response;
}

const common = ({ maxBodyBytes, idleSeconds, handle, failed }: ListenerOptions) => ({
  maxRequestBodySize: maxBodyBytes, idleTimeout: idleSeconds, fetch: handle,
  error(error: unknown): Response {
    try {
      return failed(error);
    } catch {
      // What comes out here Bun would print, with its text and our source code.
      return new Response(null, { status: 500 });
    }
  },
  // Otherwise Bun answers an exception with a page that contains source code.
  development: false,
});

export function listenOnSocket(socket: string, options: ListenerOptions): Listener {
  const server = Bun.serve({ unix: socket, ...common(options) });
  return { close: () => server.stop() };
}

/** Loopback addresses of this machine. Containers often have no IPv6, and Bun does not tell a missing address from a port that is taken. */
const loopback = (): string[] => {
  const present = Object.values(networkInterfaces()).flatMap((addresses) => addresses?.map(({ address }) => address) ?? []);
  return ["127.0.0.1", ...(present.includes("::1") ? ["::1"] : [])];
};

/** `localhost` is both addresses. If somebody else had one of them, clients could reach a foreign program under our name, so it is both or none. */
export async function listenOnPort(port: number, options: ListenerOptions, addresses: readonly string[] = loopback()): Promise<Listener> {
  const servers: { stop(): Promise<void> }[] = [];
  const close = async () => { await Promise.all(servers.map((server) => server.stop())); };
  try {
    for (const hostname of addresses) servers.push(Bun.serve({ hostname, port, ...common(options) }));
  } catch (error) {
    await close();
    // Linux says EACCES for a port below 1024. Left as it is, that would be told as a folder that cannot be written.
    if (!["EADDRINUSE", "EACCES"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
    throw new StartError("port_in_use", `Port ${port} is taken by another program, or this account may not use it.`, { port });
  }
  return { close };
}

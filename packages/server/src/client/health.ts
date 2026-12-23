// SPDX-License-Identifier: AGPL-3.0-only

// Finding a server and asking who it is (README 3.2). The launcher needs no more of a client than this.

import { constants, lstatSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Health } from "../contract/index.ts";

export interface Published { readonly pid: number; readonly instance: string; readonly socket: string }

/** What `server.json` of a project says, if the folder of the socket belongs to this user and is closed to others. */
export function publishedServer(root: string): Published | undefined {
  try {
    // Without waiting, in case a pipe lies there.
    const file = readFileSync(join(root, ".keraia/run/server.json"), { encoding: "utf8", flag: constants.O_RDONLY | constants.O_NONBLOCK });
    const { pid, instance, endpoints } = JSON.parse(file) as { pid: number; instance: string; endpoints: { transport: string; path?: string }[] };
    const socket = endpoints.find(({ transport }) => transport === "unix")?.path;
    if (typeof socket !== "string" || typeof instance !== "string") return undefined;
    const folder = lstatSync(dirname(socket));
    return folder.isDirectory() && folder.uid === process.getuid?.() && (folder.mode & 0o077) === 0 ? { pid, instance, socket } : undefined;
  } catch {
    return undefined;
  }
}

/**
 * `undefined`: nobody has answered in this time. Always over a new connection: a kept one would lead to the server that was
 * behind this path before (measured with Bun 1.4.4).
 */
export async function askHealth(socket: string, waitMs = 2_000): Promise<Health | undefined> {
  try {
    const response = await fetch("http://localhost/v1/health", { unix: socket, keepalive: false, headers: { "X-Keraia-Client": "keraia-launcher/0.1.0" }, signal: AbortSignal.timeout(waitMs) });
    return response.ok ? await response.json() as Health : undefined;
  } catch {
    return undefined;
  }
}

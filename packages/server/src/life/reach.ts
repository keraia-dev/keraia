// SPDX-License-Identifier: AGPL-3.0-only

import { lstatSync } from "node:fs";
import { dirname, join } from "node:path";
import { projectPaths } from "@keraia/kernel/project";
import type { Life } from "../ports/index.ts";

/** Which files have these names now. */
const identify = (paths: readonly string[]): string => paths.map((path) => {
  const file = lstatSync(path, { throwIfNoEntry: false });
  return file ? `${file.dev}:${file.ino}` : "none";
}).join();

interface Reach {
  readonly root: string;
  readonly socket: string;
  /** Then there is a token, next to the socket. */
  readonly hasPort: boolean;
  readonly life: Pick<Life, "onWatch" | "status" | "stop">;
  readonly isHeld: () => boolean;
  /** Makes the folder, the socket, the token and `server.json` again. */
  readonly again: () => void;
}

/**
 * A server holds the lock whether anybody can reach it or not, so no other one can take its place (LIFE-08). If its socket,
 * the folder of the socket, the token or `server.json` is gone or somebody else's, it makes them again. Without the lock they
 * belong to its successor. Then nobody can find this server any more, not even to end it, so it ends by itself, after its
 * clients have heard that the lock is lost.
 */
export function stayReachable({ root, socket, hasPort, life, isHeld, again }: Reach): void {
  const files = [socket, join(projectPaths(root).internal, "run", "server.json"), ...(hasPort ? [join(dirname(socket), "token")] : [])];
  const home = identify([root]);
  let made = identify(files);
  life.onWatch(() => {
    // Nothing may be made where the project is not any more. `Records.look` finds that out as well and ends the server.
    if (identify([root]) !== home || identify(files) === made) return;
    if (!isHeld()) {
      if (life.status.state === "read_only") life.stop("stopping").catch(() => {});
      return;
    }
    again();
    made = identify(files);
  });
}

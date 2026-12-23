// SPDX-License-Identifier: AGPL-3.0-only

// What programs outside the server need of START: the launcher, `init` and the tools of the kernel.

import { realpathSync } from "node:fs";
import { type LockOwner, type LockState, lockOf } from "@keraia/kernel/core";
import { projectPaths } from "@keraia/kernel/project";
import { SERVER_PROGRAM, hostOf } from "./host.ts";
import { enclosingProject } from "./layout.ts";

export { cleanEnvironment } from "./environment.ts";
export { SERVER_PROGRAM, hostOf } from "./host.ts";
export { noteLedger } from "./index.ts";
export { type Reaching, hashOfSettings } from "./settings.ts";
export { jsonLine } from "../text.ts";

/** The spelling under which a server knows the folder, or `undefined` if there is none or it lies inside a project. Nothing in it may be believed then. */
export function projectFolder(folder: string): string | undefined {
  try {
    const root = realpathSync.native(folder);
    return enclosingProject(root) === undefined ? root : undefined;
  } catch {
    return undefined;
  }
}

function lockIn(root: string): LockState {
  try {
    return lockOf(projectPaths(root).ledger, hostOf(SERVER_PROGRAM));
  } catch {
    // Nobody here can read or end such a server. If there is none, the next start says what is wrong with the folder.
    return { state: "unclear" };
  }
}

/** The living server that holds the lock of the project. The lock decides, never a socket or `server.json`. */
export function serverOf(root: string): LockOwner | undefined {
  const { state, owner } = lockIn(root);
  return state === "held" && owner?.program === SERVER_PROGRAM ? owner : undefined;
}

/** Whether the process of this owner is still there. A server gives its lock back last of all, but it ends a moment later. */
export function isRunning({ pid, start }: LockOwner): boolean {
  return hostOf(SERVER_PROGRAM).startOf(pid) === start;
}

/** Somebody has just made the lock and is about to write whose it is. If nothing comes, the kernel takes it for abandoned after 10 s. */
export function isBeingTaken(root: string): boolean {
  const { state, owner } = lockIn(root);
  return state === "held" && !owner;
}

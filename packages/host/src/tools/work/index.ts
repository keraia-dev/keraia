// SPDX-License-Identifier: AGPL-3.0-only

// WORK, the half without the server: what the generator can do in `work/`, and what the ledger learns of it.

import { WorkFolder } from "@keraia/kernel/workspace";
import type { Sha256, Ulid } from "@keraia/schema";
import type { Recovery, Tool, Transaction } from "../../ports.ts";
import type { WorkDesk, WorkPorts } from "./desk.ts";
import { fileTools } from "./files.ts";
import { WorkLock } from "./lock.ts";
import { lookForSession, workRecovery } from "./look.ts";
import { shellTool } from "./shell.ts";
import { type ChangeLimits, Versions } from "./versions.ts";

export type { WorkPorts } from "./desk.ts";
export { WorkLock } from "./lock.ts";
export { createOriginCheck, type OriginPorts } from "./origin.ts";
export { CHANGE_LIMITS, type ChangeLimits } from "./versions.ts";

export interface Work {
  /** `shell`, `ws_read`, `ws_write`, `ws_edit`. Which of them a session gets is decided by the settings and by the sandbox. */
  readonly tools: readonly Tool[];
  readonly recovery: Recovery;
  /** Whoever changes a file in `work/` for the person holds it, so that no command is blamed for the change. */
  readonly lock: WorkLock;
  /** What the ledger says of the content of each file. A file that differs was changed by nobody knows whom. */
  expected(): Promise<ReadonlyMap<string, Sha256>>;
}

export interface WorkOptions {
  /** Canonical path of the project. */
  readonly root: string;
  /** The last event that nobody here has written, if the ledger came from elsewhere. */
  readonly receivedUntil?: number;
  readonly limits?: ChangeLimits;
}

/** One for the whole server, because there is one `work/`. From the stage `processes` on it lets nothing begin and ends what runs. */
export function createWork(ports: WorkPorts, { root, receivedUntil, limits }: WorkOptions): Work {
  const leaving = new AbortController();
  const folder = (name: "work" | "library") => new WorkFolder(root, { name, pass: (step) => ports.steps.pass(step) });
  const work = folder("work");
  const desk: WorkDesk = { ports, work, library: folder("library"), lock: new WorkLock(), versions: new Versions(ports, work, limits), leaving: leaving.signal };
  ports.life.onLeaving("processes", async () => {
    leaving.abort();
    // Nothing gets it back: the last act has ended, and there is no other.
    await desk.lock.take();
  });
  return { tools: [shellTool(desk), ...fileTools(desk)], recovery: workRecovery(desk, receivedUntil), lock: desk.lock, expected: () => desk.versions.expected() };
}

/**
 * For RUN: looks at `work/` when a session begins and returns what to add to the command that records the session. What the
 * person has put there before the agent could write is then known as the person's.
 */
export function createLook(ports: WorkPorts, { root, limits }: WorkOptions): () => Promise<(tx: Transaction, session: Ulid) => void> {
  const versions = new Versions(ports, new WorkFolder(root), limits);
  return () => lookForSession({ ports, versions });
}

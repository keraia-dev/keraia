// SPDX-License-Identifier: AGPL-3.0-only

// Looks at `work/` when no command runs: at the start of a session, and after a crash. A change that no recorded act
// explains is observed and not attributed, and D-ORIGIN treats it like one of the agent (WORK-02, WORK-04).

import { KERNEL_ACTOR } from "@keraia/kernel/core";
import { workHistory, workTraces } from "@keraia/kernel/workspace";
import type { LedgerEvent, Ulid } from "@keraia/schema";
import type { Recovery, State, Transaction } from "../../ports.ts";
import type { WorkDesk } from "./desk.ts";
import type { Look } from "./versions.ts";

type At = Extract<LedgerEvent, { type: "workspace.observed" }>["data"]["at"];

/** Records a look. `false`, and nothing, if the ledger has said more of `work/` since. */
export function observed(tx: Transaction, { seq, manifest, changes, changesOmitted, open }: Look, at: At, place: { session: Ulid } | { doc: null }): boolean {
  if (tx.of(workHistory).seq !== seq) return false;
  tx.append({ type: "workspace.observed", actor: KERNEL_ACTOR, ...place, data: { manifest, changes, ...(changesOmitted !== undefined && { changesOmitted }), at, ...(open && { run: open.run }) } });
  return true;
}

async function look({ ports, versions }: Pick<WorkDesk, "ports" | "versions">): Promise<Look | undefined> {
  const manifest = await ports.shell.files?.().catch(() => undefined);
  if (manifest) return versions.look(manifest);
  // Nothing is recorded then, commands are refused, and D-ORIGIN lets no file pass that changed in the meantime.
  ports.log.write("warn", "work_not_listed");
  return undefined;
}

/**
 * For the start of a session: looks, and returns what to do in the command that records it. If a command runs in another
 * session, or somebody has written meanwhile, it does nothing, because their events say what there is.
 */
export async function lookForSession(desk: Pick<WorkDesk, "ports" | "versions">): Promise<(tx: Transaction, session: Ulid) => void> {
  const seq = desk.ports.journal.read((state) => state.of(workHistory).seq);
  const found = await look(desk);
  return (tx, session) => { if (found?.isNew && !found.open && found.seq === seq) observed(tx, found, "session_start", { session }); };
}

/**
 * Before the agent writes for the first time: what is there now is the person's. Later nobody could tell. Does nothing once
 * the ledger has a list.
 */
export async function firstLook(desk: Pick<WorkDesk, "ports" | "versions">, session: Ulid): Promise<void> {
  if (desk.ports.journal.read((state) => state.of(workHistory).manifest)) return;
  const record = await lookForSession(desk);
  await desk.ports.journal.record((tx) => record(tx, session));
}

/**
 * After a crash: ends what a command has left running, then lists what is in `work/` now and names the command as the one
 * from which the changes may come. It also looks when events were lost, or when the ledger comes from elsewhere:
 * `receivedUntil` is the last event that nobody here has written.
 */
export function workRecovery(desk: WorkDesk, receivedUntil?: number): Recovery {
  let found: Look | undefined;
  return {
    name: "work",
    // After the settings. The end of the call that ran the command is for RUN and needs nothing from here.
    order: 10,
    async before(state: State) {
      const { open, seq } = state.of(workHistory);
      const isUnknown = open !== undefined || state.of(workTraces).open !== undefined || (receivedUntil !== undefined && seq <= receivedUntil);
      if (!isUnknown) return;
      if (open) {
        const ended = await desk.ports.shell.endLeftovers(open.run).catch(() => undefined);
        if (ended === undefined) desk.ports.log.write("warn", "leftovers_unknown");
      }
      found = await look(desk);
    },
    closing(tx) {
      if (found) observed(tx, found, "recovery", found.open?.session === undefined ? { doc: null } : { session: found.open.session });
      found = undefined;
    },
  };
}

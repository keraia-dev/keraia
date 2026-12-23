// SPDX-License-Identifier: AGPL-3.0-only

// WRITER. Phase 1. The only folder that opens a ledger or a blob store.

import { existsSync } from "node:fs";
import { join } from "node:path";
import { HandleIssuer, Ledger, LedgerError, type LoadProgress, type LockedLedger, type Runtime, handleIndex } from "@keraia/kernel/core";
import { projectPaths } from "@keraia/kernel/project";
import type { LedgerEvent } from "@keraia/schema";
import { type StartCode, StartError } from "../codes.ts";
import type { Limits } from "../limits.ts";
import type { Held, Site } from "../ports/index.ts";
import type { Seams } from "../seams.ts";
import { WriterStore, blobFiles } from "./blobs.ts";
import { Contradiction, Ties } from "./contradictions.ts";
import { LedgerHistory } from "./history.ts";
import { type FreeBytes, Place, freeBytes } from "./place.ts";
import { LedgerWriter, SyncError } from "./writer.ts";

export interface WriterDeps extends Pick<Seams, "clock" | "random" | "handleRandom" | "sync" | "io" | "host" | "steps" | "log"> {
  readonly limits: Limits;
  /** Replaced by tests: a disk that is almost full. */
  readonly free?: FreeBytes;
}

/** Why the kernel did not open the ledger, in the words of the launcher. The kernel gives the details. */
const START_CODE: Partial<Record<LedgerError["code"], [StartCode, string]>> = {
  locked: ["locked", "Another process holds this project."],
  lock_lost: ["locked", "Another process holds this project."],
  locked_elsewhere: ["locked_by_other_host", "The lock of this project names another computer. If no program uses the project there, a person can remove the lock in the project folder: rm .keraia/ledger/ledger.lock"],
  lock_unclear: ["locked", "Nothing says who has locked this project. If no program uses it on any computer, a person can remove the lock in the project folder: rm .keraia/ledger/ledger.lock"],
  missing: ["ledger_missing", "There is no ledger here."],
  torn: ["ledger_torn", "The last write to the ledger was interrupted. Nothing that was confirmed is lost."],
  truncated: ["ledger_truncated", "Confirmed events are missing at the end of the ledger."],
  head_mismatch: ["ledger_head_mismatch", "Nothing proves that the ledger is complete."],
  corrupt: ["ledger_corrupt", "The ledger is damaged. Restore a backup."],
  too_new: ["ledger_too_new", "The ledger was written by a newer version of Keraia. Its chain is intact, but this version does not know all of its content. Update Keraia."],
};

/** What the synchronisation of a clock may take back without anybody having set it. */
const CLOCK_SLACK_MS = 1_000;

/** Step 4: takes the lock. Everything that takes long is left to `load`, so that the socket is there before it (START-01). */
export function acquire(site: Site, { clock, random, handleRandom, sync, io, host, steps, log, limits, free = freeBytes }: WriterDeps): Held {
  const paths = projectPaths(site.root);
  const file = join(paths.ledger, "events.jsonl");
  // Blobs and the lock are synced through the same function, but only the sync of an append is a step of a command.
  let appending = false;
  const runtime: Runtime = {
    now: () => clock.now(), random, step: (name) => steps.pass(name), ...(host && { host }),
    sync(fd) {
      if (appending) steps.pass("sync.before");
      try {
        sync.sync(fd);
      } catch (cause) {
        throw new SyncError(cause);
      }
      if (appending) steps.pass("sync.after");
    },
  };
  const orStartError = <T>(run: () => T): T => {
    try {
      return run();
    } catch (error) {
      // What the index of the kernel finds has the form `corrupt` with the contradiction as its cause.
      if (error instanceof LedgerError && error.code === "corrupt" && error.cause instanceof LedgerError) throw inconsistent(error.line!);
      if (!(error instanceof LedgerError)) throw error;
      // Without the folder the lock is gone, too, but nobody took it.
      const known = START_CODE[error.code === "lock_lost" && !existsSync(file) ? "missing" : error.code];
      if (!known) throw error;
      const { line, facts } = error;
      throw new StartError(known[0], known[1], { ...(line !== undefined && { line }), ...facts });
    }
  };

  const place = new Place(site.root, file, limits, free);
  let locked: LockedLedger;
  try {
    locked = orStartError(() => Ledger.lock(paths.ledger, { runtime, ...(io && { io }), maxBytes: limits.commandBytes }));
  } catch (error) {
    place.close();
    throw error;
  }
  /** Ends what there is by now: the lock, or the ledger with its lock. */
  let end = () => locked.release();
  return {
    async load(progress) {
      const { ledger, ties } = await checked(locked.load(), orStartError, async ({ done, total }) => {
        progress(done, total);
        await steps.reach("load.slice");
        await clock.turn();
      });
      end = () => ledger.close();
      const store = new WriterStore(paths.blobs, runtime);
      const writer = new LedgerWriter({
        parts: { ledger, blobs: store, handles: new HandleIssuer(ledger.project(handleIndex), handleRandom), runtime }, ties, place, isHeld: locked.isHeld, steps, log, limits,
        append(events, command) {
          appending = true;
          try {
            return ledger.append(events, command);
          } finally {
            appending = false;
          }
        },
      });
      end = () => writer.close();
      const first = ledger.events[0] as LedgerEvent<"project.initialized">;
      // The last event alone would not do: the first one with a wrong time would make the clock look right.
      const timeOf = (from: number, latest = 0) => ledger.events.slice(from).reduce((found, { ts }) => Math.max(found, Date.parse(ts)), latest);
      const loaded = timeOf(0);
      let [latest, seen] = [loaded, ledger.events.length];
      const offset = () => clock.now() - clock.monotonic();
      const atLoad = offset();
      const isBehind = () => {
        [latest, seen] = [timeOf(seen, latest), ledger.events.length];
        const now = clock.now() + CLOCK_SLACK_MS;
        // An event of this process may have been the one with the wrong time. It counts only if the clock was also set back since the start.
        return now < loaded || (now < latest && offset() < atLoad - CLOCK_SLACK_MS);
      };
      return {
        writer, history: new LedgerHistory(ledger), blobs: blobFiles(store, { steps, writer }), project: { id: first.id, name: first.data.name }, durability: sync.durability,
        look() {
          writer.look();
          return { diskLow: place.diskLow, clockBehind: isBehind() };
        },
      };
    },
    isHeld: locked.isHeld,
    release() {
      end();
      place.close();
    },
  };
}

/**
 * Lets the kernel check the ledger step by step, and requests be answered `between` the steps (START-02). The ties
 * between the events are checked on the way, because the last step may write to the ledger.
 */
async function checked(check: ReturnType<LockedLedger["load"]>, orStartError: <T>(run: () => T) => T, between: (progress: LoadProgress) => Promise<void>): Promise<{ ledger: Ledger; ties: Ties }> {
  const ties = new Ties();
  for (;;) {
    const step = orStartError(() => check.next());
    if (step.done) return { ledger: step.value, ties };
    try {
      for (const event of step.value.events) follow(ties, event);
      await between(step.value);
    } catch (error) {
      // Closes the file and comes out here again.
      check.throw(error);
    }
  }
}

/** The chain is intact, so this is not the damage that a backup would heal. */
const inconsistent = (seq: number) => new StartError("ledger_inconsistent", "An event in the ledger contradicts the ones before it. The ledger can still be read, checked and exported.", { seq });

function follow(ties: Ties, event: LedgerEvent): void {
  try {
    ties.check([event]);
  } catch (error) {
    if (!(error instanceof Contradiction)) throw error;
    throw inconsistent(event.seq);
  }
  ties.learn([event]);
}

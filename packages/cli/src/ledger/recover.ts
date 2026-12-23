// SPDX-License-Identifier: AGPL-3.0-only

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { Ledger, LedgerError, lockOf, systemRuntime } from "@keraia/kernel/core";
import { projectPaths } from "@keraia/kernel/project";
import { systemSeams } from "@keraia/server/seams";
import { accountName, hostOf, isNoted, noteLedger } from "@keraia/server/tools";
import type { LedgerEvent } from "@keraia/schema";

/** What a person has agreed to by naming the option. */
export interface Consent { readonly lostEvents: boolean; readonly unprovenEnd: boolean }

/** How long somebody else may have the ledger: another recovery, or a server that is about to refuse it. */
const PATIENCE_MS = 10_000;
const PAUSE_MS = 200;

const eventsOf = (root: string): string => join(projectPaths(root).ledger, "events.jsonl");

const NOTHING = "The ledger is complete. There was nothing to recover.";

/** Repairs the end of the ledger, and says what was done. That there is nothing to repair is no error: two people may ask at once. */
export async function recover(root: string, { lostEvents, unprovenEnd }: Consent, patienceMs = PATIENCE_MS): Promise<string> {
  const dir = projectPaths(root).ledger;
  if (!existsSync(eventsOf(root))) throw new LedgerError("missing", "there is no ledger");
  const { sync } = systemSeams().sync;
  const runtime = { ...systemRuntime, sync, host: hostOf("keraia-kernel ledger recover") };
  const by = { kind: "human", username: accountName() } as const;
  for (const until = performance.now() + patienceMs; ;) {
    if (lockOf(dir, runtime.host).state !== "held") {
      try {
        // A ledger that nobody at this machine has accepted is not made ours by a repair: the next start asks.
        const isOurs = isNoted(root);
        if (isOurs) noteLedger(root, { sync, open: true });
        const ledger = Ledger.recover(dir, { runtime, ...(lostEvents && { acceptLostEventsBy: by }), ...(unprovenEnd && { acceptUnprovenEndBy: by }) });
        const { seq, data } = ledger.events.findLast((event) => event.type === "ledger.recovered")!;
        ledger.close();
        if (isOurs) noteLedger(root, { sync });
        return [
          `The ledger is repaired. Event ${seq} records what was done:`,
          ...(data.removedBytes > 0 ? [`- ${data.removedBytes} bytes of an interrupted write were removed. Nothing that had been confirmed was in them.`] : []),
          ...(data.lost ? [`- The loss of the events ${data.lost.from} to ${data.lost.head.seq} was accepted by ${by.username}.`] : []),
          ...(data.unprovenEnd ? [`- That nothing proves the end of the ledger was accepted by ${by.username}.`] : []),
        ].join("\n");
      } catch (error) {
        if (!(error instanceof LedgerError)) throw error;
        if (error.code === "nothing_to_recover") return NOTHING;
        if (error.code !== "locked" || performance.now() > until) throw error;
      }
    } else if (isWhole(dir, runtime)) {
      return NOTHING;
    } else if (performance.now() > until) {
      throw new LedgerError("locked", "another program has the ledger open");
    }
    await sleep(PAUSE_MS);
  }
}

/** Whether the ledger would open as it is. Asked under a name that knows no owner of the lock, because next to one `read` leaves out an incomplete end. */
function isWhole(dir: string, runtime: typeof systemRuntime & { host: ReturnType<typeof hostOf> }): boolean {
  try {
    return Ledger.read(dir, { runtime: { ...runtime, host: { ...runtime.host, id: "nobody" } } }).length > 0;
  } catch {
    return false;
  }
}

/** Without a word about damage: nobody has to look for a backup. */
export const contradicts = (seq: number): string =>
  `event ${seq} contradicts the ones before it, which is a mistake of Keraia. Every line is as it was written, so the ledger can still be read, checked and exported`;

/** For a person, with the option that would help. */
export function whyNot({ code, message, line, facts, cause }: LedgerError, root: string): string {
  if (code === "corrupt" && cause instanceof LedgerError) return `${contradicts(line!)}. Nothing was changed`;
  switch (code) {
    case "missing": return "there is no ledger here. Call it in the folder of the project";
    case "corrupt": return `the ledger is damaged${line === undefined ? "" : ` in line ${line}`}, and not only at its end. Nothing was changed. Restore a backup`;
    case "too_new": return "the ledger was written by a newer version of Keraia. Nothing was changed. Update Keraia";
    case "truncated": return `the ledger ends with event ${facts["found"]}, and event ${facts["expected"]} was confirmed. A backup is better than to go on without the events between them. Nothing was changed. Whoever accepts the loss adds --accept-lost-events`;
    case "head_mismatch":
      if (facts["head"] === undefined) return message;
      if (facts["head"] === "other_ledger") return "the ledger is another one than the file \"head\" next to it names. Nothing was changed. Restore a backup of both";
      return `the file that names the last event is ${facts["head"]}, so nothing proves that the ledger is complete. ${lastEvent(root)}. Nothing was changed. If that is the end you know, add --accept-unproven-end`;
    case "unreadable": return `the drive reported an error while ${facts["path"]} was read. Nothing was changed, and the ledger itself may be whole. Copy the folder to another drive, or restore a backup`;
    case "torn": return `the last write was interrupted: ${facts["tailBytes"]} bytes at the end are not complete, and nothing in them had been confirmed. Nothing was changed`;
    case "locked": return "another program has the ledger open. Try again when it has ended";
    default: return message;
  }
}

/** The end that a person is asked to vouch for. Every line has been checked before anybody is asked. */
function lastEvent(root: string): string {
  const lines = readFileSync(eventsOf(root), "utf8").split("\n").slice(0, -1);
  // An incomplete command at the end is about to be removed.
  let event: LedgerEvent;
  do event = JSON.parse(lines.pop()!) as LedgerEvent;
  while (event.command && event.command.index < event.command.count - 1);
  return `It ends with event ${event.seq}, ${event.type}, of ${event.ts}`;
}

// SPDX-License-Identifier: AGPL-3.0-only

// `keraia-kernel ledger check`: whether the ledger is whole, and if not, where it breaks and what to do. It only reads and
// takes no lock, so it also works next to a server and on a volume that cannot be written.

import { Ledger, LedgerError, LedgerIndex, systemRuntime } from "@keraia/kernel/core";
import { projectPaths } from "@keraia/kernel/project";
import type { LedgerEvent } from "@keraia/schema";
import { Contradiction, Ties } from "@keraia/server/ties";
import { hostOf } from "@keraia/server/tools";
import { contradicts, whyNot } from "./recover.ts";

/** What the check found, for a person. */
export interface Finding { readonly isWhole: boolean; readonly words: string }

export function checkLedger(root: string): Finding {
  let events: LedgerEvent[];
  try {
    events = Ledger.read(projectPaths(root).ledger, { runtime: { ...systemRuntime, host: hostOf("keraia-kernel ledger check") } });
  } catch (error) {
    if (error instanceof LedgerError) return { isWhole: false, words: `${whyNot(error, root)}${remedy(error)}` };
    throw error;
  }
  const wrong = firstContradiction(events);
  if (wrong !== undefined) return { isWhole: false, words: `${contradicts(wrong)}. No server opens it like this. Keep the folder as it is, and report the number of the event` };
  const { seq, type, ts } = events.at(-1)!;
  return { isWhole: true, words: `The ledger is complete: ${events.length} events, every line is as it was written, and none contradicts another.\nIt ends with event ${seq}, ${type}, of ${ts}.` };
}

/** The same two looks as at a start of the server (packages/server/src/writer/index.ts). */
function firstContradiction(events: readonly LedgerEvent[]): number | undefined {
  const [index, ties] = [new LedgerIndex(), new Ties()];
  for (const event of events) {
    try {
      index.load(event);
      ties.check([event]);
    } catch (error) {
      if (error instanceof LedgerError || error instanceof Contradiction) return event.seq;
      throw error;
    }
    ties.learn([event]);
  }
  return undefined;
}

/** The command that the launcher would offer, too. For everything else there is none. */
function remedy({ code, facts }: LedgerError): string {
  const option = code === "torn" ? "" : code === "truncated" ? " --accept-lost-events" : code === "head_mismatch" && facts["head"] !== undefined && facts["head"] !== "other_ledger" ? " --accept-unproven-end" : undefined;
  return option === undefined ? "" : `. The command for it is \`keraia-kernel ledger recover${option}\``;
}

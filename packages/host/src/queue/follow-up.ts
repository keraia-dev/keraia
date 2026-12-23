// SPDX-License-Identifier: AGPL-3.0-only

// Work that follows from the ledger and that nobody asked for or waits for. It goes one command at a time, with a turn for
// everybody else in between, and stops where it is when the server leaves: the next start finds what is still to do.

import type { Slug } from "@keraia/schema";
import type { HostPorts } from "../ports.ts";
import { Refusal } from "../refusal.ts";

export type FollowUpPorts = Pick<HostPorts, "clock" | "log" | "life">;

/** Its message could hold private text, a code of this program cannot. */
function factsOf(error: unknown): Record<string, string> {
  const { name, code } = error as { name?: unknown; code?: unknown };
  return { error: String(name), ...(typeof code === "string" && { code }) };
}

/** `step` does the work of one command for a document and says whether there is more. The result takes documents to look at. */
export function createFollowUp({ clock, log, life }: FollowUpPorts, name: string, step: (document: Slug) => Promise<boolean>): (documents: readonly Slug[]) => void {
  const due = new Set<Slug>();
  let working: Promise<void> | undefined;
  let isLeaving = false;
  life.onLeaving("jobs", () => {
    isLeaving = true;
    return working;
  });

  async function work(): Promise<void> {
    try {
      for (let [document] = due; document !== undefined && !isLeaving; [document] = due) {
        due.delete(document);
        if (await step(document)) due.add(document);
        await clock.turn();
      }
    } catch (error) {
      // Nothing can be recorded any more, or the fault would come again.
      due.clear();
      if (!(error instanceof Refusal)) log.write("error", `${name}_failed`, factsOf(error));
    }
  }
  function start(): void {
    if (working || isLeaving || due.size === 0) return;
    working = work().finally(() => {
      working = undefined;
      start();
    });
  }

  return (documents) => {
    for (const document of documents) due.add(document);
    start();
  };
}

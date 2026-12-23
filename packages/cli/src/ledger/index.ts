// SPDX-License-Identifier: AGPL-3.0-only

// `keraia-kernel ledger recover`: what the launcher offers for a ledger that does not open (docs/api/README.md 3.1), and
// `ledger check`, which only looks.

import { realpathSync } from "node:fs";
import { LedgerError } from "@keraia/kernel/core";
import { enclosingProject, unsafeEntries } from "@keraia/server/tools";
import { checkLedger } from "./check.ts";
import { recover, whyNot } from "./recover.ts";

const USAGE = "usage: keraia-kernel ledger recover [--accept-lost-events] [--accept-unproven-end]\n       keraia-kernel ledger check";
const OPTIONS: ReadonlySet<string> = new Set(["--accept-lost-events", "--accept-unproven-end"]);

/** Ends with 0 if the ledger is whole (after a recovery: whoever has repaired it), and with 4 otherwise. */
export async function runLedger(folder: string, [name, ...options]: readonly string[]): Promise<void> {
  const refuse = (why: string): never => {
    process.stderr.write(`keraia-kernel ledger: ${why}\n`);
    process.exit(4);
  };
  if (name === "check" ? options.length > 0 : name !== "recover" || !options.every((option) => OPTIONS.has(option))) return refuse(`unknown command or option\n${USAGE}`);
  const root = realpathSync.native(folder);
  // The same as at a start: what lies in a project is no project, and a link would lead the repair elsewhere.
  if (enclosingProject(root) !== undefined) return refuse("this folder belongs to another project and is none of its own");
  if (unsafeEntries(root).length > 0) return refuse("a protected folder or file of this project is a link or has a second name. `keraia serve` names it");
  try {
    if (name === "check") {
      const { isWhole, words } = checkLedger(root);
      if (!isWhole) return refuse(words);
      process.stdout.write(`${words}\n`);
      return;
    }
    process.stdout.write(`${await recover(root, { lostEvents: options.includes("--accept-lost-events"), unprovenEnd: options.includes("--accept-unproven-end") })}\n`);
  } catch (error) {
    if (error instanceof LedgerError) return refuse(whyNot(error, root));
    if (typeof (error as NodeJS.ErrnoException).code === "string") return refuse(`the drive or the system refused (${(error as NodeJS.ErrnoException).code}). Nothing is lost by another try`);
    throw error;
  }
}

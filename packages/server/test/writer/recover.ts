// SPDX-License-Identifier: AGPL-3.0-only

// A launcher whose user has agreed to the recovery. Arguments: project folder, and a file to wait for, so that several
// of them begin at the same moment. Prints what came of it.

import { existsSync } from "node:fs";
import { LedgerError } from "@keraia/kernel/core";
import { recover } from "./recovery.ts";

const [root, barrier] = process.argv.slice(2) as [string, string];
console.log("waiting");
while (!existsSync(barrier));
try {
  recover(root);
  console.log("recovered");
} catch (error) {
  if (!(error instanceof LedgerError)) throw error;
  console.log(error.code);
}

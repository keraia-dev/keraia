// SPDX-License-Identifier: AGPL-3.0-only

// A process that owns a ledger, for tests that kill it. Usage: ledger-child.ts <mode> <dir>
import { Ledger, LedgerError } from "../../src/core/index.ts";
import { glossary } from "./events.ts";

const [mode, dir] = process.argv.slice(2) as [string, string];
try {
  const ledger = Ledger.open(dir);
  if (mode === "append-forever") for (let i = 0; ; i++) process.stdout.write(`${ledger.append([glossary(`t${i}`), glossary(`u${i}`)]).at(-1)!.seq}\n`);
  if (mode === "exit-without-close") process.exit(0);
  if (mode === "hold") { process.stdout.write("held\n"); setTimeout(() => ledger.close(), 60_000); }
} catch (error) {
  process.stdout.write(`${error instanceof LedgerError ? error.code : String(error)}\n`);
}

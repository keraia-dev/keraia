// SPDX-License-Identifier: AGPL-3.0-only

// A process that owns a ledger, for tests that kill it. Usage: ledger-child.ts <mode> <dir> [open|recover|create <n>], or die-at-step <dir> <step>
import { closeSync, openSync } from "node:fs";
import { Ledger, LedgerError, lockOf, systemRuntime } from "../../src/core/index.ts";
import { KERNEL, glossary } from "./events.ts";

const [mode, dir, way, deadly] = process.argv.slice(2) as [string, string, string?, string?];
try {
  if (mode === "die-at-sync") {
    let calls = 0;
    const sync = () => { if (calls++ === Number(deadly)) for (;;) process.kill(process.pid, "SIGKILL"); };
    const options = { runtime: { ...systemRuntime, sync } };
    if (way === "open") Ledger.open(dir, options).close();
    else if (way === "recover") Ledger.recover(dir, options).close();
    else Ledger.create(dir, [{ type: "project.initialized", actor: KERNEL, data: { kind: "project", name: "test", format: "keraia/ledger@1" } }], options).close();
    process.stdout.write("done\n");
    process.exit(0);
  }
  const step = (name: string) => { if (mode === "die-at-step" && name === way) for (;;) process.kill(process.pid, "SIGKILL"); };
  const ledger = Ledger.open(dir, { runtime: { ...systemRuntime, step } });
  if (mode === "append-forever") for (let i = 0; ; i++) process.stdout.write(`${ledger.append([glossary(`t${i}`), glossary(`u${i}`)]).at(-1)!.seq}\n`);
  if (mode === "append-without-descriptors") {
    const taken: number[] = [];
    let code: string | undefined;
    while (code === undefined) try { taken.push(openSync("/dev/null", "r")); } catch (error) { code = (error as NodeJS.ErrnoException).code; }
    ledger.append([glossary("a")]);
    ledger.close();
    for (const fd of taken) closeSync(fd);
    process.stdout.write(`${code}, appended, ${lockOf(dir).state === "free" ? "released" : "still locked"}\n`);
  }
  if (mode === "exit-without-close") process.exit(0);
  if (mode === "hold") { process.stdout.write("held\n"); setTimeout(() => ledger.close(), 60_000); }
} catch (error) {
  process.stdout.write(`${error instanceof LedgerError ? error.code : String(error)}\n`);
}

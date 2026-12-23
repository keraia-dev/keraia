// SPDX-License-Identifier: AGPL-3.0-only

// A program that writes as the commands of `keraia-kernel` will, which do not exist yet: it adds a term to the glossary,
// through the server or by itself. Arguments: folder, key of the command, term, and how long nothing has to move before
// it gives up. One line of JSON, and exit code 0 or 4.

import { realpathSync, writeSync } from "node:fs";
import { Ledger, LedgerError, lockOf, systemRuntime } from "@keraia/kernel/core";
import { projectPaths } from "@keraia/kernel/project";
import type { LedgerEvent } from "@keraia/schema";
import { done, runKernelCommand } from "../../src/client/kernel-command.ts";
import { ClientError } from "../../src/client/problem.ts";
import { cursorOf } from "../../src/ports/index.ts";
import { SERVER_PROGRAM, hostOf, noteLedger } from "../../src/start/launcher.ts";

const [folder, key, term, stallMs] = process.argv.slice(2) as [string, string, string, string];
const root = realpathSync.native(folder);
const dir = projectPaths(root).ledger;
const host = hostOf("keraia-kernel glossary");
type Told = { by: "server" | "kernel"; cursor: string };
const told = ([event]: readonly LedgerEvent[]): Told => ({ by: "kernel", cursor: cursorOf(event!) });

function say(line: object, code: number): void {
  writeSync(1, `${JSON.stringify(line)}\n`);
  process.exit(code);
}

runKernelCommand<Told, Pick<Ledger, "append" | "eventsOf" | "close">>({
  key, serverProgram: SERVER_PROGRAM, lock: () => lockOf(dir, host),
  send: async (client, same) => ({ by: "server", cursor: done(await client.send("changeGlossary", { key: same, body: { add: [term] } })).cursor }),
  open() {
    const ledger = Ledger.open(dir, { runtime: { ...systemRuntime, host } });
    return {
      append: (...given) => ledger.append(...given), eventsOf: (given) => ledger.eventsOf(given),
      close() {
        ledger.close();
        // The next server has to know that this machine has written the last events.
        noteLedger(root, { sync() {} });
      },
    };
  },
  find: (ledger, same) => { const events = ledger.eventsOf(same); return events && told(events); },
  write: (ledger, same) => told(ledger.append([{ type: "glossary.updated", actor: { kind: "human", username: "reader" }, data: { added: [term], removed: [] } }], { key: same, fingerprint: `hmac-sha256:${"0".repeat(64)}` })),
}, { root, name: "keraia-kernel/0", limits: { startStallMs: Number(stallMs) } }).then(
  (result) => say({ ok: true, ...result }, 0),
  (error: unknown) => {
    if (error instanceof ClientError) return say({ ok: false, error: error.problem }, 4);
    if (error instanceof LedgerError) return say({ ok: false, error: { code: error.code, message: error.message, details: error.facts } }, 4);
    throw error;
  },
);

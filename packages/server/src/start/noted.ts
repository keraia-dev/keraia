// SPDX-License-Identifier: AGPL-3.0-only

// What programs without a server tell the record of this machine about a ledger they have made or added to (START-19).

import { join } from "node:path";
import { projectPaths } from "@keraia/kernel/project";
import { Register, advanced, originOf, registerFolder } from "./register.ts";
import { LedgerTail } from "./tail.ts";

const eventsOf = (root: string): string => join(projectPaths(root).ledger, "events.jsonl");

/**
 * Remembers the present end of a ledger as written on this machine. For programs that make a ledger or add to it without
 * a server, `init` and the tools of the kernel, after they have closed it; those that add to it also before, with `open`,
 * so that a crash does not matter. Otherwise the next start takes what they have written for the work of a stranger.
 * `root` is canonical.
 */
export function noteLedger(root: string, { sync, open = false }: { sync(fd: number): void; open?: boolean }): void {
  const register = new Register(registerFolder(), sync);
  LedgerTail.read(eventsOf(root), ({ last, project }) => {
    if (!last || !project) throw new Error("there is no ledger to remember");
    const entry = register.of(root, project);
    const ledger = entry.ledger?.project === project ? entry.ledger : { project, last, earlier: [], open: false };
    register.save({ ...entry, root, ledger: advanced(ledger, last, open) });
  });
}

/**
 * Whether the ledger is the one this machine remembers. If not, whoever adds to it must not note it: a person has to
 * accept it first, and the next start asks for that. `root` is canonical.
 */
export function isNoted(root: string): boolean {
  const register = new Register(registerFolder(), () => {});
  return LedgerTail.read(eventsOf(root), (tail) => tail.last !== undefined && originOf(register.of(root, tail.project).ledger, tail, tail.last) === undefined);
}

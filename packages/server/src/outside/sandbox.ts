// SPDX-License-Identifier: AGPL-3.0-only

// WORK. The one look at Python and the sandbox for everything that this server starts: the shell, the workers that read
// files and the local checker. With a look of their own one of them could run unprotected while sessions name a sandbox
// (WORK-08, RELEASE-11). Without a sandbox there is no shell; the workers run, and health says so.

import { join } from "node:path";
import { type Python, type Sandbox, detectSandbox, findPython } from "@keraia/workers";
import type { Core } from "../ports/index.ts";

/** `missing` says why there is no sandbox. */
export type Found = { readonly python?: Python } & ({ readonly sandbox: Sandbox } | { readonly sandbox?: undefined; readonly missing: string });
export type Look = () => Promise<Found>;

/** So long nobody looks again for a sandbox that was not there. */
const REST_MS = 60_000;

/** The interpreter comes from whoever starts the server, by its absolute path; in the repository it is the one of `py/`. */
const EXECUTABLE = () => process.env["KERAIA_PYTHON"] ?? join(import.meta.dirname, "../../../../py/.venv/bin/python");

/** Starts processes each time. The server shares what `createLook` makes of it. */
export const lookHere: Look = async () => {
  const python = await findPython(EXECUTABLE()).catch(() => undefined);
  if (!python) return { missing: "no_python" };
  const status = await detectSandbox(python);
  return status.active ? { python, sandbox: status.sandbox } : { python, missing: status.reason };
};

/** Looks when somebody first needs it. A sandbox that was found stays the one of this server; without one there is another look after a while. */
export function createLook({ clock, life, log }: Pick<Core, "clock" | "life" | "log">, look: Look = lookHere): Look {
  let last: { at: number; found: Promise<Found> } | undefined;
  // After the stage `processes`, in which the last command and the last worker end.
  life.onLeaving("commands", async () => { (await last?.found)?.sandbox?.close(); });
  const next = async (): Promise<Found> => {
    // A look that breaks off, as on a machine without a free process, must not be the last one.
    const found = await look().catch((): Found => ({ missing: "does_not_start" }));
    if (!found.sandbox) log.write("warn", "sandbox_unavailable", { reason: found.missing });
    life.warn("sandbox_unavailable", !found.sandbox);
    return found;
  };
  return async () => {
    for (;;) {
      const before = last;
      const found = await before?.found;
      if (found && (found.sandbox || clock.monotonic() - before!.at < REST_MS)) return found;
      if (last === before) last = { at: clock.monotonic(), found: next() };
    }
  };
}

interface Crew<T> { readonly sandbox: Sandbox | undefined; readonly workers: T; uses: number }

/** Workers in the sandbox of this moment. Those that began without one are replaced as soon as there is one, and end when their work is done. */
export class Confined<T extends { close(): Promise<void> }> {
  readonly #look: Look;
  readonly #make: (sandbox: Sandbox | null, isFirst: boolean) => T;
  readonly #crews = new Set<Crew<T>>();
  #now: Crew<T> | undefined;

  constructor(look: Look, make: (sandbox: Sandbox | null, isFirst: boolean) => T) {
    this.#look = look;
    this.#make = make;
  }

  async use<R>(work: (workers: T, isSandboxed: boolean) => Promise<R>): Promise<R> {
    const { sandbox } = await this.#look();
    const before = this.#now;
    if (!before || (sandbox && before.sandbox !== sandbox)) {
      this.#crews.add(this.#now = { sandbox, workers: this.#make(sandbox ?? null, before === undefined), uses: 0 });
      if (before?.uses === 0) await this.#end(before);
    }
    const mine = this.#now!;
    mine.uses++;
    try {
      return await work(mine.workers, mine.sandbox !== undefined);
    } finally {
      if (--mine.uses === 0 && mine !== this.#now) await this.#end(mine);
    }
  }

  async close(): Promise<void> { await Promise.all([...this.#crews].map((crew) => this.#end(crew))); }

  async #end(crew: Crew<T>): Promise<void> {
    if (this.#crews.delete(crew)) await crew.workers.close();
  }
}

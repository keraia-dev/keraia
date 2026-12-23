// SPDX-License-Identifier: AGPL-3.0-only

// node --import formal/test/support/mistake.ts formal/diff/run.ts …
//
// Puts the mistake that KERAIA_MISTAKE describes into one file of the kernel while Node loads it. Nothing on the disk changes.

import { registerHooks } from "node:module";

/** `from` has to occur exactly once in the file, a path below `packages/kernel/src`. */
export interface Mistake { file: string; from: string; to: string }

const { file, from, to } = JSON.parse(process.env["KERAIA_MISTAKE"]!) as Mistake;
let seen = false;

registerHooks({
  load(url, context, next) {
    const loaded = next(url, context);
    if (!url.endsWith(`/packages/kernel/src/${file}`)) return loaded;
    seen = true;
    const source = typeof loaded.source === "string" ? loaded.source : Buffer.from(loaded.source as Uint8Array).toString();
    if (source.split(from).length !== 2) throw new Error(`${file} does not contain ${JSON.stringify(from)} exactly once: say where this mistake belongs now`);
    return { ...loaded, source: source.replace(from, () => to) };
  },
});
process.on("exit", () => {
  if (!seen) {
    console.error(`${file} was never loaded, so nothing was changed`);
    process.exitCode = 3;
  }
});

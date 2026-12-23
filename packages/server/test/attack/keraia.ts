// SPDX-License-Identifier: AGPL-3.0-only

// The program `keraia serve` with servers that do what files in the project tell them: `hold` lets them stand still in the
// middle of their start as long as it is there and the process it names lives, and `restarts` says how many of the next
// ones get a restart as soon as they are ready. A launcher starts itself once more as the server, so the launchers of this
// program do that as well.

import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseServe } from "../../../cli/src/serve/arguments.ts";
import { launch } from "../../../cli/src/serve/launch.ts";
import { RESTART_SIGNAL, STOP_SIGNAL } from "../../src/ports/index.ts";
import { run } from "../../src/run.ts";
import { systemSeams } from "../../src/seams.ts";

const [folder, , ...args] = process.argv.slice(2) as [string, string, ...string[]];
const options = parseServe(args);

/** The test that lets servers stand still, as long as it does. */
function holder(): number | undefined {
  try {
    return Number(readFileSync(join(folder, "hold"), "utf8"));
  } catch {
    return undefined;
  }
}

async function reach(step: string): Promise<void> {
  if (step !== "start.load" || holder() === undefined) return;
  let signals = 0;
  for (const name of [STOP_SIGNAL, RESTART_SIGNAL]) process.on(name, () => writeFileSync(join(folder, `signal ${++signals}`), name));
  // Whoever sees the file sends signals to the number in it, and an empty one would be 0: everybody in the group of the test.
  writeFileSync(join(folder, "waiting.part"), String(process.pid));
  renameSync(join(folder, "waiting.part"), join(folder, "waiting"));
  for (let test = holder(); test !== undefined; test = holder()) {
    try {
      process.kill(test, 0);
    } catch {
      // Whoever ended the test has left nobody who would let this server go on.
      process.exit(1);
    }
    await new Promise((resolve) => { setTimeout(resolve, 5); });
  }
}

if (options.detach) void launch(folder, options).then((line) => process.stdout.write(`${JSON.stringify(line)}\n`, () => process.exit(line.ok ? 0 : 1)));
else void run([folder], { version: "0.0.0-test", seams: { ...systemSeams(), steps: { pass() {}, reach } } }).then(() => {
  const restarts = join(folder, "restarts");
  const left = existsSync(restarts) ? Number(readFileSync(restarts, "utf8")) : 0;
  if (left === 0) return;
  writeFileSync(restarts, String(left - 1));
  process.kill(process.pid, RESTART_SIGNAL);
});

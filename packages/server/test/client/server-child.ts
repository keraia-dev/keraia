// SPDX-License-Identifier: AGPL-3.0-only

// The server process with every module of the shipped one. Arguments: project folder and a `Stop` as JSON.

import { existsSync, writeFileSync } from "node:fs";
import { LIMITS, type Limits } from "../../src/limits.ts";
import { run } from "../../src/run.ts";
import { systemSeams } from "../../src/seams.ts";

export interface Stop {
  /** At this step the process stands still until this file exists, and says so with the file `<until>.reached`. Without `until` it kills itself. */
  readonly at?: string;
  readonly until?: string;
  /** Counting begins when the server is ready. */
  readonly afterReady?: boolean;
  /** Then the loop goes on while the step waits, and the server answers. */
  readonly isAsync?: boolean;
  readonly limits?: Partial<Limits>;
}

const [folder, text] = process.argv.slice(2) as [string, string];
const { at, until, afterReady = true, isAsync = false, limits } = JSON.parse(text) as Stop;
const seams = systemSeams();
let armed = !afterReady;

function reached(step: string): boolean {
  if (!armed || step !== at) {
    armed ||= step === "start.ready";
    return false;
  }
  armed = false;
  // SIGKILL to oneself does not return, so nothing after the step happens, not even a `finally`.
  if (until === undefined) process.kill(process.pid, "SIGKILL");
  writeFileSync(`${until}.reached`, "");
  return true;
}
function pass(step: string): void {
  if (reached(step)) while (!existsSync(until!)) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
}

void run([folder], {
  version: "0.0.0-test", limits: { ...LIMITS, ...limits },
  seams: {
    ...seams,
    steps: {
      pass,
      async reach(step) {
        if (!isAsync) return pass(step);
        if (reached(step)) while (!existsSync(until!)) await new Promise((resolve) => { setTimeout(resolve, 5); });
      },
    },
  },
});

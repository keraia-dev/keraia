// SPDX-License-Identifier: AGPL-3.0-only

// A server process that calls tools by itself as soon as it is ready. Arguments: project folder and a `Plan` as JSON.

import { renameSync, writeFileSync } from "node:fs";
import { run } from "../../src/run.ts";
import { createOutside } from "../../src/outside/index.ts";
import { createShell, sandboxed } from "../../src/outside/shell.ts";
import type { Core } from "../../src/ports/index.ts";
import { systemSeams } from "../../src/seams.ts";
import { modulesWith, started } from "./modules.ts";
import { scriptedShell } from "./scripted.ts";

export interface Plan {
  calls: [tool: string, args: object][];
  /** The process kills itself when this step is passed. */
  kill?: string;
  /** With the real sandbox. Otherwise `make` is the only command: it writes `work/made.pdf`. */
  real?: boolean;
  /** Where to say that a call has ended, one file for each: `<said>.0`, `<said>.1`. */
  said: string;
}

const [folder, text] = process.argv.slice(2) as [string, string];
const plan = JSON.parse(text) as Plan;
const seams = systemSeams();
const pass = (step: string): void => {
  // SIGKILL to oneself does not return, so nothing after the step happens, not even a `finally`.
  if (step === plan.kill) process.kill(process.pid, "SIGKILL");
};

async function act(core: Core): Promise<void> {
  const { callTool } = await import("./calls.ts");
  await core.journal.record((tx) => tx.append(started(tx)));
  for (const [i, [tool, args]] of plan.calls.entries()) {
    const result = await callTool(core, tool, args).catch((error: Error) => ({ error: String(error.stack), ...error }));
    // Under its name it is there as a whole, or whoever waits for it reads half of it.
    writeFileSync(`${plan.said}.${i}.part`, JSON.stringify(result));
    renameSync(`${plan.said}.${i}.part`, `${plan.said}.${i}`);
  }
}

void run([folder], {
  version: "0.0.0-test", seams: { ...seams, steps: { pass, reach: async (step) => pass(step) } },
  parts: {
    modules: modulesWith((core) => { core.life.onChange(({ state }) => { if (state === "ready") void act(core); }); }),
    outside: (surroundings) => ({
      ...createOutside(surroundings),
      shell: plan.real ? createShell(surroundings, sandboxed(surroundings.site)) : scriptedShell(folder, { make: async ({ file }) => { writeFileSync(file("made.pdf"), "%PDF-1.7 made by a command"); } }),
    }),
  },
});

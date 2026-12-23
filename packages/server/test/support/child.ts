// SPDX-License-Identifier: AGPL-3.0-only

// The server process with one difference to src/main.ts: it kills itself at a named step. Arguments: project folder,
// step, how many times the step is passed before, and the step after which counting begins ("" for the beginning). Every
// sync is a step here, too, of whatever file: `sync` before it and `synced` after it.

import { run } from "../../src/run.ts";
import { systemSeams } from "../../src/seams.ts";
import { partialWrites } from "./partial.ts";

const [folder, fatal, before, from] = process.argv.slice(2) as [string, string, string, string];
let armed = from === "";
let left = Number(before);

function pass(step: string): void {
  // SIGKILL to oneself does not return, so nothing after the step happens, not even a `finally`.
  if (armed && step === fatal && left-- === 0) process.kill(process.pid, "SIGKILL");
  armed ||= step === from;
}

const seams = systemSeams();
const sync = (fd: number): void => {
  pass("sync");
  seams.sync.sync(fd);
  pass("synced");
};

void run([folder], {
  version: "0.0.0-test",
  seams: { ...seams, sync: { sync, get durability() { return seams.sync.durability; } }, io: partialWrites({ pass }), steps: { pass, reach: async (step) => pass(step) } },
});

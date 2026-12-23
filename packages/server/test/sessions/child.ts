// SPDX-License-Identifier: AGPL-3.0-only

// A server process that works through the scenario of RUN-27 by itself, model and person included, and kills itself on the
// way. Arguments: project folder, step, how many times the step is passed before, and the step after which counting
// begins ("" for the beginning).

import { startServer } from "../../src/app.ts";
import { LIMITS } from "../../src/limits.ts";
import { cursorOf } from "../../src/ports/index.ts";
import { systemSeams } from "../../src/seams.ts";
import { TestClient } from "../support/client.ts";
import { partialWrites } from "../support/partial.ts";
import { actAsPerson } from "./person.ts";
import { partsOf } from "./support.ts";

const [folder, fatal, before, from] = process.argv.slice(2) as [string, string, string, string];
let armed = from === "";
let left = Number(before);

function pass(step: string): void {
  // SIGKILL to oneself does not return, so nothing after the step happens, not even a `finally`.
  if (armed && step === fatal && left-- === 0) process.kill(process.pid, "SIGKILL");
  armed ||= step === from;
}

const { socket, records, life } = await startServer({
  folder, version: "0.0.0-test", limits: LIMITS, parts: partsOf().parts,
  seams: { ...systemSeams(), io: partialWrites({ pass }), steps: { pass, reach: async (step) => pass(step) } },
});
await actAsPerson({ client: new TestClient(socket, cursorOf(records.history.head)), history: records.history });
await life.stop("stopping");
process.exit(0);

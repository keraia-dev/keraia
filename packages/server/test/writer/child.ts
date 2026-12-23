// SPDX-License-Identifier: AGPL-3.0-only

// A server process with the modules of ./modules.ts. Arguments: project folder and a `Fault` as JSON. Without a fault it is
// src/run.ts with the real seams, like the shipped entry point.

import { existsSync, fstatSync, writeFileSync } from "node:fs";
import { run } from "../../src/run.ts";
import { LIMITS } from "../../src/limits.ts";
import { systemSeams } from "../../src/seams.ts";
import { partialWrites } from "../support/partial.ts";
import { type Fault, modules } from "./modules.ts";

const [folder, text] = process.argv.slice(2) as [string, string];
const fault = JSON.parse(text) as Fault;
const seams = systemSeams();
const left = ["start.ready", ...(fault.at ?? [])];

function pass(step: string): void {
  if (step !== left[0]) return;
  left.shift();
  if (left.length > 0 || !fault.at) return;
  if (fault.fails) throw Object.assign(new Error("injected"), { code: "EIO" });
  // SIGKILL to oneself does not return, so nothing after the step happens, not even a `finally`.
  if (!fault.until) process.kill(process.pid, "SIGKILL");
  writeFileSync(`${fault.until}.reached`, "");
  while (!existsSync(fault.until!)) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
}

/** The syncs as steps: `synced.file` is a content, `sync.folder` the moment after a rename. */
const sync = (fd: number): void => {
  const kind = fstatSync(fd).isDirectory() ? "folder" : "file";
  pass(`sync.${kind}`);
  seams.sync.sync(fd);
  pass(`synced.${kind}`);
};

void run([folder], {
  version: "0.0.0-test", parts: { modules }, limits: { ...LIMITS, ...fault.limits },
  seams: {
    ...seams, sync: { sync, get durability() { return seams.sync.durability; } }, steps: { pass, reach: async (step) => pass(step) },
    // Otherwise the writes of the shipped program, so that a limit of the system cuts them where it likes.
    ...(fault.at?.includes("append.partial") && { io: partialWrites({ pass }) }),
  },
});

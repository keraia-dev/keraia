// SPDX-License-Identifier: AGPL-3.0-only
// Stands for a server that is killed while a command runs, or with `starting` in the moment in which one starts.
import { newUlid, systemRuntime } from "@keraia/kernel/core";
import { Shell, detectSandbox, findPython } from "../../src/index.ts";

const [project, executable, command, moment] = process.argv.slice(2) as [string, string, string, string?];
const python = await findPython(executable);
const status = await detectSandbox(python);
if (!status.active) throw new Error(status.detail);
const { sandbox } = status;
if (moment === "starting") {
  const start = sandbox.start.bind(sandbox);
  sandbox.start = async (program) => {
    await start(program);
    // Time enough for a command that waits for nobody.
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1_000);
    process.kill(process.pid, "SIGKILL");
    return await new Promise(() => {});
  };
}
const run = await new Shell({ project, python, sandbox, limits: { freeBytes: 0 } }).prepare({ run: newUlid(systemRuntime), command, timeoutMs: 60_000 });
await run.start();

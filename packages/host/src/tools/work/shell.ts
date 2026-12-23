// SPDX-License-Identifier: AGPL-3.0-only

// `shell`: one command in the sandbox. Its beginning is recorded before it starts and its end as soon as it is over, by this
// tool and not with the end of the call: what a command has done stays true if the call is aborted (WORK-01).

import { KERNEL_ACTOR, newUlid } from "@keraia/kernel/core";
import { Strict, Type, type Ulid, type WorkManifest } from "@keraia/schema";
import { type FinishedRun, type PreparedRun, type Tool, ToolDenied, ToolFailed } from "../../ports.ts";
import { type WorkDesk, alone } from "./desk.ts";
import { observed } from "./look.ts";
import { outputOf } from "./present.ts";
import type { Changes } from "./versions.ts";

const COMMAND = Strict({
  command: Type.String({ minLength: 1, maxLength: 4_000, description: "For /bin/sh. It has no network and no input." }),
  dir: Type.Optional(Type.String({ maxLength: 1024, description: "A folder inside work/ to run in. Without it the command runs in work/ itself." })),
  timeout_s: Type.Optional(Type.Integer({ minimum: 1, maximum: 600, description: "Seconds until the command is stopped. The default is 120." })),
});

/** Why there was no command, or no end that anybody saw. Paths of the machine stay out of what the model reads. */
function refusalOf(error: unknown): unknown {
  const { code, message, cause } = error as { code?: unknown; message: string; cause?: unknown };
  const problem = (cause as Error | undefined)?.name === "ManifestError" ? ` ${message}.` : "";
  switch (code) {
    case "sandbox_unavailable": return new ToolDenied("sandbox_unavailable", "There is no working sandbox on this machine, so no command can run. The other tools work.");
    case "path_forbidden": return new ToolDenied("path_forbidden", "`dir` has to be an existing folder inside work/, and work/ a real folder of the project. The command did not run.");
    case "disk_low": return new ToolDenied("limit_reached", "The disk is almost full, so no command is started. Only the user can make room.");
    // Calls of this server wait for each other, so this is rare.
    case "busy": return new ToolDenied("limit_reached", "Another command is still running in work/, and only one can run at a time. This one did not run. Try again when the other one has ended.");
    case "manifest_failed": return new ToolFailed("manifest_failed", `The command did not run: the files in work/ cannot all be listed, and without the list nobody could say what a command changes.${problem}`);
    case "sandbox_failed": return new ToolFailed("sandbox_failed", "The command could not be started in the sandbox.");
    default: return error;
  }
}

/** Records `exec.started`, and before it what others have changed in `work/` since the last look. */
async function begin({ ports, versions }: WorkDesk, { session, invocation, run, command }: { session: Ulid; invocation: Ulid; run: Ulid; command: string }, { facts, before }: PreparedRun, signal: AbortSignal): Promise<void> {
  const text = await ports.blobs.store(command, { class: "work" });
  for (let isRecorded = false; !isRecorded;) {
    const look = await versions.look(before);
    signal.throwIfAborted();
    // Somebody may have restored a file after the look. Then the comparison is made again.
    ({ value: isRecorded } = await ports.journal.record((tx) => {
      const isCurrent = !look.isNew || observed(tx, look, "before_exec", { session });
      if (isCurrent) tx.append({ type: "exec.started", actor: KERNEL_ACTOR, session, data: { run, invocation, command: text, ...facts, before: look.manifest } });
      return isCurrent;
    }));
  }
}

async function end({ ports, versions }: WorkDesk, { session, run }: { session: Ulid; run: Ulid }, before: WorkManifest, finished: FinishedRun): Promise<Changes> {
  const { exit, signal, stopped, timedOut, durationMs, truncated, dropped, leftovers } = finished;
  const [stdout, stderr] = [await ports.blobs.store(finished.stdout, { class: "work" }), await ports.blobs.store(finished.stderr, { class: "work" })];
  // Without a list the end is recorded all the same, and the run stays the one from which later changes may come (WORK-20).
  const after = finished.after && await versions.list(finished.after);
  // A second copy of what has filled the disk could take the last room for the ledger (WORK-16).
  const { changes: changed, changesOmitted } = finished.after ? await versions.changes(new Map(before.map(({ path, sha256 }) => [path, sha256])), finished.after, { store: stopped !== "disk_low" }) : { changes: [] };
  await ports.steps.reach("work.finished");
  await ports.journal.record((tx) => tx.append({
    type: "exec.completed", actor: KERNEL_ACTOR, session,
    data: { run, ...(after && { after }), changed, ...(changesOmitted !== undefined && { changesOmitted }), ...(exit !== undefined && { exit }), ...(signal !== undefined && { signal }), ...(stopped && { stopped }), timedOut, durationMs, stdout, stderr, truncated, dropped, leftovers },
  }));
  return { changes: changed, ...(changesOmitted !== undefined && { changesOmitted }) };
}

export const shellTool = (desk: WorkDesk): Tool => ({
  spec: {
    name: "shell",
    description: "Runs a command in work/, in a sandbox without network. It can read library/ and write in work/. Use it to compute, to convert and to look into files. Its output is no source: no claim can cite it. When it returns, everything it has started is ended.",
    parameters: COMMAND,
  },
  run: ({ invocation, session, arguments: given, signal }) => alone(desk, signal, async (signal) => {
    const { ports } = desk;
    const { command, dir, timeout_s: seconds = 120 } = given as typeof COMMAND.static;
    const run = newUlid({ now: () => ports.clock.now(), random: ports.random });
    const prepared = await ports.shell.prepare({ run, command, ...(dir !== undefined && { dir }), timeoutMs: seconds * 1000, abort: signal }).catch((error: unknown) => { throw refusalOf(error); });
    try {
      await begin(desk, { session, invocation, run, command }, prepared, signal);
    } catch (error) {
      prepared.cancel?.();
      throw error;
    }
    ports.live.progress({ session, invocation, phase: "running" });
    const finished = await prepared.start().catch((error: unknown) => { throw refusalOf(error); });
    const { changes, changesOmitted = 0 } = await end(desk, { session, run }, prepared.before, finished);
    // What the command did is recorded. The call itself did not get to its end.
    if (finished.stopped === "aborted") throw signal.reason;
    if (finished.unlisted !== undefined) throw new ToolFailed("manifest_failed", outputOf(finished, changes, changesOmitted));
    const { exit, signal: killedBy, stopped, durationMs, dropped, leftovers } = finished;
    return () => ({
      content: outputOf(finished, changes, changesOmitted),
      output: { run, ...(exit !== undefined && { exit }), ...(killedBy !== undefined && { signal: killedBy }), ...(stopped && { stopped }), durationMs, dropped, leftovers, changed: changes.length + changesOmitted },
    });
  }),
});

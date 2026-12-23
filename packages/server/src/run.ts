// SPDX-License-Identifier: AGPL-3.0-only

// The server as a process: one folder as argument, one line of JSON on standard output (README 3.1), signals, exit
// code, log file. Used by the shipped main.ts and, with other seams, by the test support, so both run the same code.

import { writeSync } from "node:fs";
import { join } from "node:path";
import { projectPaths } from "@keraia/kernel/project";
import { type ServerOptions, startServer } from "./app.ts";
import { StartError } from "./codes.ts";
import { factsOf } from "./fault.ts";
import { openFilesLimit, streamsWithin } from "./life/descriptors.ts";
import { type LifeDeps, type ServerLife, StartInterrupted, createLife } from "./life/index.ts";
import { createLog } from "./life/log.ts";
import { installedVersion } from "./life/program.ts";
import { LIMITS } from "./limits.ts";
import { type Leaving, RESTART_SIGNAL, STOP_SIGNAL } from "./ports/index.ts";
import { jsonLine } from "./text.ts";
import { acquire } from "./writer/index.ts";

/**
 * Exit codes: 0 after a stop in good order, 1 otherwise. After 1 the next start may find the lock of a dead process.
 *
 * SIGTERM, SIGINT and `STOP_SIGNAL` stop the server, `RESTART_SIGNAL` announces a successor. Whoever sends SIGTERM or
 * SIGINT once more does not wait any longer.
 */
export async function run([folder]: readonly string[], options: Omit<ServerOptions, "folder">): Promise<void> {
  if (folder === undefined) {
    process.stderr.write("usage: server <project folder>\n");
    process.exit(1);
  }
  let [life, isLogLost]: [ServerLife | undefined, boolean] = [undefined, false];
  /** The log is opened before there is a `life`, and it can fail at any time after that. */
  const tellOfLog = (): void => life?.warn("log_unwritable", isLogLost);
  const log = createLog({ clock: options.seams.clock, fallback: options.seams.log, onLost: () => { isLogLost = true; tellOfLog(); } });
  let running = false;

  const exit = (code: 0 | 1): never => {
    log.close();
    process.exit(code);
  };
  const refuse = (code: string, message: string, details: object = {}): never => {
    report({ ok: false, error: { code, message, details } });
    return exit(1);
  };

  /**
   * An exception that nobody expected (LIFE-03). What is in memory becomes ledger, so nothing more may happen here, not
   * even a `bye`: the end of the streams without one tells the clients the truth, that this was a crash.
   */
  const die = (error: unknown): void => {
    try {
      log.write("error", "fatal", factsOf(error));
      if (!running) report({ ok: false, error: MISTAKE });
    } finally {
      process.exit(1);
    }
  };
  process.on("uncaughtException", die);
  process.on("unhandledRejection", die);
  // Whoever read it may be gone. Entries that nobody can get any more are no reason to end (LIFE-10).
  process.stderr.on("error", () => {});

  let [demands, successor] = [0, false];
  /** The launcher that waits for this start goes on if somebody else has asked for a new server. */
  const stopped = () => refuse("stopping", STOPPED, successor ? { restarting: true } : {});
  const leave = (why: Extract<Leaving, "stopping" | "restarting">) => {
    successor = why === "restarting";
    // Before there is a lock there is nothing to give back.
    if (!life) return stopped();
    // A start closes itself what it has opened, as soon as it notices.
    if (!running) return life.interrupt();
    void life.stop(why);
  };
  const demand = () => {
    if (demands++ === 0 || !life) return leave("stopping");
    void life.abandon().finally(() => (running ? exit(1) : stopped()));
  };
  for (const signal of ["SIGTERM", "SIGINT"] as const) process.on(signal, demand);
  process.on(STOP_SIGNAL, () => leave("stopping"));
  process.on(RESTART_SIGNAL, () => leave("restarting"));

  const limits = options.limits ?? LIMITS;
  const parts: ServerOptions["parts"] = {
    ...options.parts,
    // The first moment at which something may be written into the folder.
    acquire(site, deps) {
      const held = (options.parts?.acquire ?? acquire)(site, deps);
      log.open(join(projectPaths(site.root).internal, "log"));
      return held;
    },
    createLife(deps: LifeDeps) {
      life = (options.parts?.createLife ?? createLife)({ ...deps, memory: () => process.memoryUsage.rss() });
      tellOfLog();
      return life;
    },
  };
  try {
    const { about } = await startServer({
      ...options, folder, parts, seams: { ...options.seams, log },
      limits: { ...limits, published: { ...limits.published, streams: streamsWithin(openFilesLimit(), limits.published.streams) } },
    });
    running = true;
    // Not only a signal ends the server: after its folder is gone it ends by itself.
    life!.onChange(({ state }) => { if (state === "stopping") life!.stop("stopping").then(() => exit(0), () => exit(1)); });
    const version = installedVersion();
    life!.onWatch(() => { if (installedVersion() !== version) life!.warn("restart_needed", true); });
    report({ ok: true, instance: about.instance });
  } catch (error) {
    if (error instanceof StartError) refuse(error.code, error.message, error.details);
    if (error instanceof StartInterrupted) stopped();
    log.write("error", "start_failed", factsOf(error));
    refuse(MISTAKE.code, MISTAKE.message);
  }
}

const STOPPED = "The server was stopped before it was ready.";
const MISTAKE = { code: "internal", message: "The server made a mistake while it started. Its log has the entry.", details: {} };

/** Written before the process can end, also into a pipe. Whoever started the server may be gone; it serves the others all the same. */
function report(line: object): void {
  try {
    writeSync(1, jsonLine(line));
  } catch {
    // See above.
  }
}

// SPDX-License-Identifier: AGPL-3.0-only

// The program `keraia`, started by ../bin/keraia with the folder of the caller as first argument. The working directory
// is `/`. No top-level await, for the reason given in packages/server/src/main.ts.

import { delimiter, join } from "node:path";
import { init } from "./init.ts";
import { serve } from "./serve/index.ts";
import { stop } from "./serve/stop.ts";

const COMMANDS: Readonly<Record<string, (folder: string, args: readonly string[]) => Promise<void>>> = { init, serve, stop };

/** The window. It starts the server by its name, and that has to be the program that is running here. */
async function open(folder: string): Promise<void> {
  process.env["PATH"] = [join(import.meta.dirname, "../bin"), process.env["PATH"]].filter(Boolean).join(delimiter);
  // Only here, because the other commands need nothing of what draws on a screen.
  const { runTui } = await import("@keraia/tui");
  await runTui(folder);
}

const [folder, name, ...args] = process.argv.slice(2);
const isScreen = process.stdin.isTTY && process.stdout.isTTY;
const command = name === undefined ? (isScreen ? open : undefined) : Object.hasOwn(COMMANDS, name) ? COMMANDS[name] : undefined;
if (folder === undefined || !command) {
  process.stderr.write(`usage: keraia [${Object.keys(COMMANDS).join("|")} [options]]\n${name === undefined ? "Without a command it needs a terminal.\n" : ""}`);
  process.exit(2);
}
void command(folder, args);

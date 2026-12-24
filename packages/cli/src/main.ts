// SPDX-License-Identifier: AGPL-3.0-only

// The program `keraia`, started by ../bin/keraia with the folder of the caller as first argument. The working directory
// is `/`. No top-level await, for the reason given in packages/server/src/main.ts.

import { delimiter, join } from "node:path";
import { about } from "./about.ts";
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

const USAGE = `usage: keraia [${Object.keys(COMMANDS).join("|")} [options]]\n`;
const HELP = `${USAGE}
  keraia              open the window for the project in this folder
  keraia init [name]  make a project of this folder
  keraia serve        run the server of this folder; --detach: in the background
  keraia stop         end the server of this folder
  keraia --version    say the version

keraia-kernel checks bibliographies and bundles without a model: keraia-kernel --help
`;

const [folder, name, ...args] = process.argv.slice(2);
const isQuestion = name !== undefined && ["--version", "--help", "-h", "help"].includes(name);
const isScreen = process.stdin.isTTY && process.stdout.isTTY;
const command = isQuestion ? () => about("keraia", name, HELP) : name === undefined ? (isScreen ? open : undefined) : Object.hasOwn(COMMANDS, name) ? COMMANDS[name] : undefined;
if (folder === undefined || !command) {
  process.stderr.write(`${USAGE}${name === undefined ? "Without a command it needs a terminal.\n" : ""}`);
  process.exit(2);
}
void command(folder, args);

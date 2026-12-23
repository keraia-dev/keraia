// SPDX-License-Identifier: AGPL-3.0-only

import { realpathSync } from "node:fs";
import { basename } from "node:path";
import { systemRuntime } from "@keraia/kernel/core";
import { ProjectError, initProject } from "@keraia/kernel/project";
import { systemSeams } from "@keraia/server/seams";
import { enclosingProject, hostOf, noteLedger } from "@keraia/server/tools";

const USAGE = "usage: keraia init [name]";

/** `keraia init`: makes a project of this folder, under its name or another. Files that are there are kept. */
export async function init(folder: string, args: readonly string[]): Promise<void> {
  const refuse = (why: string, code = 1): never => {
    process.stderr.write(`keraia init: ${why}\n`);
    process.exit(code);
  };
  if (args.length > 1 || args[0]?.startsWith("-")) return refuse(`it takes a name and no options\n${USAGE}`, 2);
  const root = realpathSync.native(folder);
  // What lies there was made by the agent or came from somebody else (START-20).
  const outer = enclosingProject(root);
  if (outer !== undefined) return refuse(`this folder belongs to the project ${outer}. Nothing was made`);
  const { sync } = systemSeams().sync;
  try {
    initProject(root, { name: args[0] ?? basename(root), runtime: { ...systemRuntime, sync, host: hostOf("keraia init") } });
  } catch (error) {
    if (error instanceof ProjectError && error.code === "invalid_name") return refuse(`${error.message}. ${USAGE}`, 2);
    if (error instanceof ProjectError) return refuse(error.message);
    if (typeof (error as NodeJS.ErrnoException).code === "string") return refuse(`the folder cannot be written (${(error as NodeJS.ErrnoException).code}). Once it can, the same command goes on`);
    throw error;
  }
  // Or the first start would take the ledger for one from another machine.
  noteLedger(root, { sync });
  process.stdout.write(`This folder is a project now. \`keraia serve\` starts its server.\n`);
}

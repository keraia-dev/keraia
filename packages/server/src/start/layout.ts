// SPDX-License-Identifier: AGPL-3.0-only

import { existsSync, lstatSync, readdirSync } from "node:fs";
import { basename, dirname, join } from "node:path";

const FOLDERS = [".keraia", ".keraia/ledger", ".keraia/blobs", ".keraia/index", ".keraia/tmp", ".keraia/tmp/jobs", "out", "work", "bundles", "library"];
const SETTINGS = ["keraia.toml", "policy.toml", "INSTRUCTIONS.md"];
/** `run` has rules of its own (place.ts), and what lies in `tmp` is only ever deleted. */
const OWN_RULES = new Set([".keraia/run", ".keraia/tmp"]);
/** More than anybody reads. */
const LISTED = 100;

/**
 * Entries of a project that are not what their names say: a folder that is a link would open its target to the agent, and
 * a second name of a file in `.keraia/` or of a settings file would be a way around every rule for the first one. Missing
 * entries are no danger.
 */
export function unsafeEntries(root: string): string[] {
  const found: string[] = [];
  const entry = (path: string) => lstatSync(join(root, path), { throwIfNoEntry: false });
  for (const path of FOLDERS) if (!found.some((above) => path.startsWith(`${above}/`)) && entry(path)?.isDirectory() === false) found.push(path);
  const inspect = (path: string): void => {
    const stat = entry(path);
    if (stat && (!stat.isFile() || stat.nlink > 1)) found.push(path);
  };
  SETTINGS.forEach(inspect);
  const walk = (folder: string): void => {
    // Some volumes list in the order of names, others in one that means nothing to a person.
    for (const child of readdirSync(join(root, folder), { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const path = `${folder}/${child.name}`;
      if (OWN_RULES.has(path) || found.includes(path)) continue;
      if (child.isDirectory()) walk(path);
      else inspect(path);
    }
  };
  if (!found.includes(".keraia") && entry(".keraia")) walk(".keraia");
  return found.slice(0, LISTED);
}

const HOLDS_FOREIGN = new Set(["work", "out", "library", "bundles", ".keraia"]);

/**
 * The project in whose `work`, `out`, `library` or `bundles` the folder lies. What is there was made by the agent or came
 * from somebody else, so it is never a project, whatever it looks like.
 */
export function enclosingProject(folder: string): string | undefined {
  for (let [inner, outer] = [folder, dirname(folder)]; inner !== outer; [inner, outer] = [outer, dirname(outer)]) {
    if (HOLDS_FOREIGN.has(basename(inner).toLowerCase()) && existsSync(join(outer, ".keraia/ledger/events.jsonl"))) return outer;
  }
  return undefined;
}

// SPDX-License-Identifier: AGPL-3.0-only

// Where bundles may lie. They hold verdicts and probes, so no path may lead to a folder that the agent reads (BUNDLE-07):
// `bundles` has to be a folder itself, and a bundle a file directly in it. Nothing here follows a link.

import { lstatSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { projectPaths } from "@keraia/kernel/project";
import { refuse } from "../codes.ts";

/** What this module makes in `.keraia/tmp`. */
export const UNFINISHED = "bundle-";
/** `.keraia/tmp`, which no sandbox shows. Only its folder `jobs` is for commands. */
export const temporaryFolder = (root: string): string => dirname(projectPaths(root).jobs);

/** The folder `bundles/`. Throws if a link or something else is in its place. */
export function bundlesFolder(root: string): string {
  const { bundles } = projectPaths(root);
  const found = lstatSync(bundles, { throwIfNoEntry: false });
  if (!found) mkdirSync(bundles, { mode: 0o700 });
  else if (!found.isDirectory()) throw refuse("path_refused");
  return bundles;
}

/** The place of an existing bundle that a request names. */
export function bundleFile(root: string, file: string): string {
  const name = /^bundles\/([^/\\\p{Cc}]+)$/u.exec(file)?.[1];
  if (name === undefined || name === "." || name === "..") throw refuse("path_refused");
  const path = join(bundlesFolder(root), name);
  const found = lstatSync(path, { throwIfNoEntry: false });
  if (!found) throw refuse("not_found");
  if (!found.isFile()) throw refuse("path_refused");
  return path;
}

/** What a crash has left: files that never got their name. */
export function clearUnfinished(root: string): void {
  const remove = (folder: string, prefix: string) => {
    if (!lstatSync(folder, { throwIfNoEntry: false })?.isDirectory()) return;
    for (const name of readdirSync(folder)) if (name.startsWith(prefix)) rmSync(join(folder, name), { recursive: true, force: true });
  };
  remove(temporaryFolder(root), UNFINISHED);
  // On a disk without hard links the exporter copies the file next to its last place first.
  remove(projectPaths(root).bundles, ".tmp-");
}

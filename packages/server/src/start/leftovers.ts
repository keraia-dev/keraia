// SPDX-License-Identifier: AGPL-3.0-only

import { readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { projectPaths } from "@keraia/kernel/project";
import { WorkFolder } from "@keraia/kernel/workspace";

/** What the kernel calls a file in `work/` until it is complete. A person or a command has no reason for such a name. */
const UNFINISHED = /^\.keraia-[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
/** As many entries as a list of `work/` may have (WORK-17). What lies behind them stays. */
const ENTRIES = 20_000;

/**
 * Removes what a crash has left: files that never got their name, and the folders of jobs. Links are removed, not
 * followed. Blobs that no event names stay: they cost only space, and `getBlob` does not serve them. What cannot be
 * removed is reported and stays.
 */
export function clearLeftovers(root: string, failed: (error: unknown) => void): void {
  const { internal, ledger, blobs, jobs } = projectPaths(root);
  const attempt = <T>(action: () => T): T | undefined => {
    try {
      return action();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") failed(error);
      return undefined;
    }
  };
  const remove = (folder: string, isLeftover: (name: string) => boolean) => {
    for (const name of attempt(() => readdirSync(folder)) ?? []) if (isLeftover(name)) attempt(() => rmSync(join(folder, name), { recursive: true, force: true }));
  };
  const isUnnamed = (name: string) => name.startsWith(".tmp-");
  const hashes = join(blobs, "sha256");
  for (const folder of [internal, join(internal, "run"), ledger, ...(attempt(() => readdirSync(hashes)) ?? []).map((name) => join(hashes, name))]) remove(folder, isUnnamed);
  remove(jobs, () => true);

  const work = new WorkFolder(root);
  const folders = [""];
  let seen = 0;
  for (let folder = folders.shift(); folder !== undefined && seen < ENTRIES; folder = folders.shift()) {
    const inside = folder;
    for (const { name, stat } of attempt(() => work.entries(inside)) ?? []) {
      seen++;
      const path = inside === "" ? name : `${inside}/${name}`;
      if (stat.isDirectory()) folders.push(path);
      else if (stat.isFile() && UNFINISHED.test(name)) attempt(() => rmSync(join(root, "work", path), { force: true }));
    }
  }
}

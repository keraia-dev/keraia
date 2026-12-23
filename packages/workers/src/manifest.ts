// SPDX-License-Identifier: AGPL-3.0-only

// The state of `work/`: every regular file with its hash. D-ORIGIN refuses to import what the agent
// made, so a file that is missing here could become a source. The scan therefore finds everything
// or fails, and always hashes: a script can restore size and time of a file it has changed.

import { createHash } from "node:crypto";
import { type BigIntStats, constants } from "node:fs";
import { type FileHandle, chmod, lstat, open, readdir } from "node:fs/promises";
import { join } from "node:path";
import type { Sha256, WorkManifest } from "@keraia/schema";

export class ManifestError extends Error {
  /** Relative to the folder, if one file is to blame. */
  readonly path: string | undefined;

  constructor(problem: string, path?: string) {
    super(path === undefined ? problem : `${JSON.stringify(path)}: ${problem}`);
    this.name = "ManifestError";
    this.path = path;
  }
}

export interface ManifestLimits { files: number; bytes: number }
export const MANIFEST_LIMITS: ManifestLimits = { files: 20_000, bytes: 2 * 1024 ** 3 };

/** What a file was before and after; `null` means there was none. */
export interface FileChange { path: string; before: Sha256 | null; after: Sha256 | null }

const CHUNK = 1 << 20;
const same = (a: BigIntStats, b: BigIntStats) => a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;

/** Never follows a link and never waits for a pipe, whatever a command has left there. */
async function openRegular(path: string, name: string): Promise<{ file: FileHandle; stat: BigIntStats }> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  const stat = await file.stat({ bigint: true });
  if (stat.isFile()) return { file, stat };
  await file.close();
  throw new ManifestError("is not a regular file", name);
}

async function hashFile(path: string, name: string, expected: BigIntStats): Promise<Sha256> {
  const { file, stat } = await openRegular(path, name);
  try {
    const hash = createHash("sha256");
    const buffer = Buffer.allocUnsafe(Math.min(CHUNK, Number(stat.size) + 1));
    for (let { bytesRead } = await file.read(buffer); bytesRead > 0; { bytesRead } = await file.read(buffer)) hash.update(buffer.subarray(0, bytesRead));
    if (!same(stat, expected) || !same(stat, await file.stat({ bigint: true }))) throw new ManifestError("changed during the scan", name);
    return `sha256:${hash.digest("hex")}`;
  } finally {
    await file.close();
  }
}

/** `lstat`, and if asked for it gives the owner back the rights that a command can take away from its files. */
async function lookAt(path: string, reopen: () => boolean): Promise<BigIntStats> {
  const stat = await lstat(path, { bigint: true });
  const needed = stat.isDirectory() ? 0o700n : stat.isFile() ? 0o400n : 0n;
  if ((stat.mode & needed) === needed || !reopen()) return stat;
  await chmod(path, Number((stat.mode & 0o7777n) | needed));
  return await lstat(path, { bigint: true });
}

/**
 * `dir` must be a canonical folder. Links and special files are not files of the manifest and are not followed.
 * While `reopen` says so, unreadable files are made readable, or a command could hide what it has made. It must not say so
 * while a command runs: a path could become a link to something else between the look and the change.
 */
export async function scanFolder(dir: string, limits: ManifestLimits = MANIFEST_LIMITS, reopen = () => false): Promise<WorkManifest> {
  const manifest: WorkManifest = [];
  const links = new Map<bigint, { count: bigint; seen: bigint; name: string }>();
  let bytes = 0n;
  const folders = [""];
  await lookAt(dir, reopen);
  for (let folder = folders.pop(); folder !== undefined; folder = folders.pop()) {
    let entries: Buffer[];
    try {
      entries = await readdir(join(dir, folder), { encoding: "buffer" }) as unknown as Buffer[];
    } catch (error) {
      throw new ManifestError(`cannot be read: ${(error as NodeJS.ErrnoException).code}`, folder);
    }
    for (const raw of entries) {
      const entry = raw.toString("utf8");
      const name = folder ? `${folder}/${entry}` : entry;
      if (!Buffer.from(entry).equals(raw)) throw new ManifestError("a file name is not UTF-8", name);
      const path = join(dir, name);
      const stat = await lookAt(path, reopen);
      if (stat.isDirectory()) folders.push(name);
      if (!stat.isFile()) continue;
      bytes += stat.size;
      if (manifest.length >= limits.files || bytes > limits.bytes) throw new ManifestError(`more than ${limits.files} files or ${limits.bytes} bytes`);
      if (stat.nlink > 1n) links.set(stat.ino, { count: stat.nlink, seen: (links.get(stat.ino)?.seen ?? 0n) + 1n, name });
      try {
        manifest.push({ path: name, sha256: await hashFile(path, name, stat), bytes: Number(stat.size) });
      } catch (error) {
        throw error instanceof ManifestError ? error : new ManifestError(`cannot be read: ${(error as NodeJS.ErrnoException).code}`, name);
      }
    }
  }
  // A second name outside, for example of the ledger or of a paper, would let a write here change that file.
  for (const { count, seen, name } of links.values()) if (seen < count) throw new ManifestError("is a hard link to a file outside the folder", name);
  return manifest.sort((a, b) => (a.path < b.path ? -1 : 1));
}

export function compareManifests(before: WorkManifest, after: WorkManifest): FileChange[] {
  const [old, now] = [before, after].map((manifest) => new Map(manifest.map(({ path, sha256 }) => [path, sha256]))) as [Map<string, Sha256>, Map<string, Sha256>];
  return [...new Set([...old.keys(), ...now.keys()])].sort()
    .map((path) => ({ path, before: old.get(path) ?? null, after: now.get(path) ?? null }))
    .filter(({ before, after }) => before !== after);
}

/** The bytes of a file from a manifest, or an error if it is not that file any more. */
export async function readScanned(dir: string, { path, sha256 }: { path: string; sha256: Sha256 }): Promise<Uint8Array> {
  const { file } = await openRegular(join(dir, path), path);
  try {
    const bytes = await file.readFile();
    if (`sha256:${createHash("sha256").update(bytes).digest("hex")}` !== sha256) throw new ManifestError("changed after the scan", path);
    return bytes;
  } finally {
    await file.close();
  }
}

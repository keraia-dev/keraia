// SPDX-License-Identifier: AGPL-3.0-only

// Files of `work/` by the path a model or a person has given (spec 7.2). The sandbox does not hold this process, so a
// link that a command left there would lead it anywhere. Nothing here follows one: every folder on the way is looked at
// with `lstat` and from then on named by its identity, so whatever takes its place later is not used either.

import { randomUUID } from "node:crypto";
import { type BigIntStats, closeSync, constants, fchmodSync, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Sha256 } from "@keraia/schema";
import { sha256, syncDirectory } from "../core/index.ts";

export type WorkProblem =
  /** Not a relative path of plain names, or one that leads through a link. */
  | "path"
  /** The folder has the file under another spelling, which `path` names. */
  | "spelling"
  /** A folder, a link, a pipe, or something that may not be read. */
  | "not_a_file"
  /** It has a second name, perhaps outside the folder: reading would show that file. */
  | "second_name"
  | "too_large"
  /** It is not what it was a moment ago. Nothing was written. */
  | "changed";

export class WorkError extends Error {
  readonly code: WorkProblem;
  readonly path: string;

  constructor(code: WorkProblem, path: string) {
    super(`${code}: ${JSON.stringify(path)}`);
    this.name = "WorkError";
    this.code = code;
    this.path = path;
  }
}

/** Refuses what no model and no person may ask for. A command can still make a file with such a name, and lists show it. */
export function assertPlainPath(path: string): void {
  namesOf(path);
  if (path.length > 1024 || !path.isWellFormed() || /[\u0000-\u001f\u007f-\u009f\\]/.test(path) || path.split("/")[0]!.includes(":")) throw new WorkError("path", path);
}

/** The names on the way to a file. None of them means another folder. */
function namesOf(path: string): string[] {
  const names = path.split("/");
  if (path.includes("\0") || names.some((name) => name === "" || name === "." || name === "..")) throw new WorkError("path", path);
  return names;
}

export interface WorkFile {
  /** As the folder lists it. */
  path: string;
  bytes: Uint8Array;
  sha256: Sha256;
  stat: BigIntStats;
}

const isSame = (a: BigIntStats, b: BigIntStats) => a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;
const look = (path: string) => lstatSync(path, { bigint: true, throwIfNoEntry: false });
/** On macOS `O_NOFOLLOW_ANY`, which refuses a link anywhere on the way: on some volumes files have no number (exFAT). The system takes only one of the two. */
const NOFOLLOW = process.platform === "darwin" ? 0x20000000 : constants.O_NOFOLLOW;

export class WorkFolder {
  readonly #root: string;
  readonly #name: string;
  readonly #pass: (step: string) => void;

  /** `root` is the canonical path of the project. `pass` is told between a check and what relies on it. */
  constructor(root: string, { name = "work", pass = () => {} }: { name?: "work" | "library"; pass?: (step: string) => void } = {}) {
    this.#root = root;
    this.#name = name;
    this.#pass = pass;
  }

  /**
   * The whole file, or `undefined` if there is none. The bytes are those of one moment. `fromList` is for a path that a list
   * of the folder has given: its spelling is right, and whether all names of the file lie in the folder is known.
   */
  read(path: string, maxBytes: number, { fromList = false } = {}): WorkFile | undefined {
    const found = this.open(path, { fromList });
    if (!found) return undefined;
    const { fd, stat } = found;
    try {
      if (stat.nlink > 1n && !fromList) throw new WorkError("second_name", path);
      if (stat.size > maxBytes) throw new WorkError("too_large", path);
      const bytes = readFileSync(fd);
      if (!isSame(stat, fstatSync(fd, { bigint: true }))) throw new WorkError("changed", path);
      return { path, bytes, sha256: sha256(bytes), stat };
    } finally {
      closeSync(fd);
    }
  }

  /** For whoever reads a file in pieces, and then closes the descriptor. Its links are not counted here. */
  open(path: string, { fromList = false } = {}): { fd: number; stat: BigIntStats } | undefined {
    return this.#at(path, { fromList }, (folder, name) => {
      const found = this.#find(folder, name, path, fromList);
      if (!found) return undefined;
      if (!found.isFile()) throw new WorkError("not_a_file", path);
      this.#pass("work.checked");
      const fd = openRegular(join(folder, name), path);
      const stat = fstatSync(fd, { bigint: true });
      if (stat.isFile()) return { fd, stat };
      closeSync(fd);
      throw new WorkError("not_a_file", path);
    });
  }

  /** What a folder lists, `""` being the whole. Nothing is opened. Names that are no UTF-8 come out damaged and lead nowhere. */
  entries(path: string): { name: string; stat: BigIntStats }[] {
    return this.#at(path === "" ? "*" : `${path}/*`, { fromList: true }, (folder) => readdirSync(folder).flatMap((name) => {
      const stat = look(join(folder, name));
      return stat ? [{ name, stat }] : [];
    })) ?? [];
  }

  /** Puts `content` in the place of `replaces`, which `read` has returned. Whoever reads the file sees the old content or the new one. */
  write(path: string, content: Uint8Array, replaces: WorkFile | undefined): void {
    this.#at(path, { make: true }, (folder, name) => {
      const temporary = join(folder, `.keraia-${randomUUID()}`);
      const target = join(folder, name);
      const fd = openSync(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | NOFOLLOW, 0o600);
      try {
        try {
          writeFileSync(fd, content);
          if (replaces) fchmodSync(fd, Number(replaces.stat.mode & 0o777n));
          fsyncSync(fd);
        } finally {
          closeSync(fd);
        }
        this.#pass("work.written");
        const now = this.#find(folder, name, path);
        if (replaces ? !now || !isSame(now, replaces.stat) : now) throw new WorkError("changed", path);
        // The file system decides what a new name is. An empty file holds it until the content is there.
        if (!replaces) closeSync(openSync(target, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | NOFOLLOW, 0o600));
        renameSync(temporary, target);
      } catch (error) {
        rmSync(temporary, { force: true });
        throw (error as NodeJS.ErrnoException).code === "EEXIST" ? new WorkError("changed", path) : error;
      }
      syncDirectory(folder, fsyncSync);
      return undefined;
    });
  }

  /** Runs `use` with the folder of the last name. Without `make` a folder that is missing means that there is no file. */
  #at<T>(path: string, { make = false, fromList = false }, use: (folder: string, name: string) => T | undefined): T | undefined {
    const names = namesOf(path);
    const file = names.pop()!;
    const opened: number[] = [];
    try {
      let folder = this.#enter(this.#root, this.#name, path, opened);
      for (const [depth, name] of names.entries()) {
        const here = names.slice(0, depth + 1).join("/");
        const found = this.#find(folder, name, here, fromList);
        if (!found) {
          if (!make) return undefined;
          mkdirSync(join(folder, name), { mode: 0o700 });
        }
        folder = this.#enter(folder, name, path, opened);
      }
      return use(folder, file);
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException;
      throw code === "EACCES" || code === "EPERM" ? new WorkError("not_a_file", path) : error;
    } finally {
      for (const fd of opened) closeSync(fd);
    }
  }

  /** A name for the folder that leads to it alone: by its number on macOS, by an open descriptor on Linux. */
  #enter(parent: string, name: string, path: string, opened: number[]): string {
    const at = join(parent, name);
    const stat = look(at);
    if (!stat?.isDirectory()) throw new WorkError("path", path);
    this.#pass("work.entered");
    if (process.platform === "darwin") {
      const numbered = `/.vol/${stat.dev}/${stat.ino}`;
      return look(numbered)?.ino === stat.ino ? numbered : at;
    }
    const fd = openFolder(at, path);
    opened.push(fd);
    return `/proc/self/fd/${fd}`;
  }

  /** What is there under this name. If the volume finds it although the folder lists it differently, that is an error, or a file would have two histories. */
  #find(folder: string, name: string, path: string, fromList = false): BigIntStats | undefined {
    const stat = look(join(folder, name));
    if (!stat || fromList) return stat;
    const entries = readdirSync(folder);
    if (entries.includes(name)) return stat;
    const listed = entries.find((entry) => look(join(folder, entry))?.ino === stat.ino);
    // Without an entry it has just gone.
    if (listed === undefined) return undefined;
    throw new WorkError("spelling", [...path.split("/").slice(0, -1), listed].join("/"));
  }
}

/** What the origin of a file is judged by, together with its bytes. `changedAt` is its `ctime` in milliseconds: nobody can set it back. */
export interface OfferedFile { sha256: Sha256; changedAt: number }

/**
 * A file that a person offers as a source. It may lie anywhere but in the folders of the project that belong to the kernel
 * or to the agent, by whatever path or link it was named.
 */
export function readOffered(root: string, path: string, maxBytes: number): OfferedFile & { bytes: Uint8Array } {
  const real = realpathSync.native(path);
  const identity = (dir: string) => { const stat = statSync(dir, { bigint: true, throwIfNoEntry: false }); return stat && `${stat.dev}:${stat.ino}`; };
  const closed = new Set([".keraia", "work", "out", "bundles"].map((name) => identity(join(root, name))).filter((found) => found !== undefined));
  for (let dir = dirname(real), below = real; dir !== below; below = dir, dir = dirname(dir)) if (closed.has(identity(dir)!)) throw new WorkError("path", path);
  const fd = openRegular(real, path);
  try {
    const stat = fstatSync(fd, { bigint: true });
    if (!stat.isFile()) throw new WorkError("not_a_file", path);
    if (stat.size > maxBytes) throw new WorkError("too_large", path);
    const bytes = readFileSync(fd);
    if (!isSame(stat, fstatSync(fd, { bigint: true }))) throw new WorkError("changed", path);
    return { bytes, sha256: sha256(bytes), changedAt: Number(stat.ctimeNs / 1_000_000n) };
  } finally {
    closeSync(fd);
  }
}

/** What was a folder a moment ago may be a link by now, or gone. */
function openFolder(dir: string, path: string): number {
  try {
    return openSync(dir, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === "ENOTDIR" || code === "ELOOP" || code === "ENOENT") throw new WorkError("changed", path);
    throw error;
  }
}

/** Never follows a link and never waits for a pipe. */
function openRegular(file: string, path: string): number {
  try {
    return openSync(file, constants.O_RDONLY | constants.O_NONBLOCK | NOFOLLOW);
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === "ELOOP") throw new WorkError("not_a_file", path);
    if (code === "ENOENT") throw new WorkError("changed", path);
    throw error;
  }
}

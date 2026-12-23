// SPDX-License-Identifier: AGPL-3.0-only

import { closeSync, existsSync, fstatSync, lstatSync, openSync, statfsSync } from "node:fs";
import type { Limits } from "../limits.ts";
import type { ReadOnlyReason } from "../ports/index.ts";

/** Bytes that are free for this user on the volume of `path`. What the system says is an estimate: a full APFS volume showed 1 MB. */
export type FreeBytes = (path: string) => number;
export const freeBytes: FreeBytes = (path) => {
  const { bavail, bsize } = statfsSync(path);
  return bavail * bsize;
};

/**
 * The folder and the ledger file as they were at the start. After a move, a deletion or the loss of the volume the open
 * files can still be written to, and only a look at the paths shows that nobody will find what was written.
 */
export class Place {
  readonly #root: string;
  readonly #file: string;
  readonly #free: FreeBytes;
  readonly #limits: Pick<Limits, "diskLowBytes" | "diskFullBytes">;
  /** Our own descriptor, because it tells a file that was moved from one that was deleted. */
  #fd: number | undefined;
  readonly #home: { readonly root: string | undefined; readonly file: string | undefined };

  /** A ledger that is missing here is for the kernel to report. */
  constructor(root: string, file: string, limits: Pick<Limits, "diskLowBytes" | "diskFullBytes">, free: FreeBytes) {
    this.#root = root;
    this.#file = file;
    this.#limits = limits;
    this.#free = free;
    this.#fd = existsSync(file) ? openSync(file, "r") : undefined;
    this.#home = { root: identityOf(root), file: identityOf(file) };
  }

  /** Why nothing may be written here any more. The folder comes first: without it the lock is gone, too, but nobody took it. */
  lost(): ReadOnlyReason | undefined {
    if (identityOf(this.#root) !== this.#home.root) return this.#isDeleted() ? "project_gone" : "project_moved";
    const file = identityOf(this.#file);
    if (file === undefined) return "project_gone";
    if (file !== this.#home.file) return "ledger_replaced";
    return this.#hasLess(this.#limits.diskFullBytes) ? "storage_full" : undefined;
  }

  get diskLow(): boolean { return this.#hasLess(this.#limits.diskLowBytes); }

  close(): void {
    if (this.#fd !== undefined) closeSync(this.#fd);
    this.#fd = undefined;
  }

  #hasLess(bytes: number): boolean {
    try {
      return this.#free(this.#root) < bytes;
    } catch {
      return false;
    }
  }

  #isDeleted(): boolean {
    try {
      return this.#fd === undefined || fstatSync(this.#fd).nlink === 0;
    } catch {
      // The volume was taken away.
      return true;
    }
  }
}

function identityOf(path: string): string | undefined {
  try {
    const { dev, ino } = lstatSync(path, { bigint: true });
    return `${dev}:${ino}`;
  } catch {
    return undefined;
  }
}

// SPDX-License-Identifier: AGPL-3.0-only

import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, renameSync, writeSync } from "node:fs";
import { join } from "node:path";
import { factsOf } from "../fault.ts";
import type { Clock, Log } from "../ports/index.ts";

const FILE = "server.log";
/** With the current one. */
const FILES = 3;
const FILE_BYTES = 10 * 1024 * 1024;
/** Equal entries within this time are counted instead of written. */
const MERGE_MS = 60_000;
/** Different entries that are remembered for that. */
const REMEMBERED = 200;
/** Never waits, not even for the reader of a pipe with our name, and never follows a link. */
const APPEND = constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW | constants.O_NONBLOCK;

interface LogFile extends Log {
  /** From now on entries go into this folder. If that is not possible, they stay with `fallback`, and the server goes on. */
  open(folder: string): void;
  /** Writes the counts that are still open. */
  close(): void;
}

interface LogOptions {
  readonly clock: Pick<Clock, "now" | "after">;
  /** Gets everything before `open` and after a failure. */
  readonly fallback: Log;
  readonly fileBytes?: number;
  /** The log cannot be written, and that stays so until the next start. */
  readonly onLost?: () => void;
}

type Entry = Parameters<Log["write"]>;

/**
 * The diagnostic log: one line of JSON per entry, at most three files of 10 MiB. Written at once and never synced, so the
 * last entry before a crash is there and no commit waits for the drive.
 */
export function createLog({ clock, fallback, fileBytes = FILE_BYTES, onLost = () => {} }: LogOptions): LogFile {
  /** Entries of the last minute and how often each came again. */
  const seen = new Map<string, { readonly entry: Entry; again: number }>();
  let cancel = () => {};
  let file: { readonly folder: string; fd: number; size: number } | undefined;

  function put(...[level, code, facts]: Entry): void {
    if (!file) return fallback.write(level, code, facts);
    const line = Buffer.from(`${JSON.stringify({ at: new Date(clock.now()).toISOString(), level, code, ...facts })}\n`);
    try {
      if (file.size > 0 && file.size + line.length > fileBytes) rotate(file);
      file.size += writeSync(file.fd, line);
    } catch (error) {
      giveUp(error);
      fallback.write(level, code, facts);
    }
  }

  function giveUp(error: unknown): void {
    if (file) closeSync(file.fd);
    file = undefined;
    fallback.write("error", "log_failed", factsOf(error));
    onLost();
  }

  function rotate(current: NonNullable<typeof file>): void {
    const name = (age: number) => join(current.folder, age === 0 ? FILE : `${FILE}.${age}`);
    for (let age = FILES - 1; age > 0; age--) if (lstatSync(name(age - 1), { throwIfNoEntry: false })) renameSync(name(age - 1), name(age));
    const next = openFile(current.folder);
    closeSync(current.fd);
    Object.assign(current, next);
  }

  function count(): void {
    cancel();
    const repeated = [...seen.values()].filter(({ again }) => again > 0);
    seen.clear();
    for (const { entry: [level, code, facts], again } of repeated) put(level, code, { ...facts, repeated: again });
  }

  return {
    write(...entry) {
      const key = JSON.stringify(entry);
      const known = seen.get(key);
      if (known) {
        known.again++;
        return;
      }
      if (seen.size === REMEMBERED) count();
      if (seen.size === 0) cancel = clock.after(MERGE_MS, count);
      seen.set(key, { entry, again: 0 });
      put(...entry);
    },
    open(folder) {
      try {
        mkdirSync(folder, { recursive: true, mode: 0o700 });
        if (!lstatSync(folder).isDirectory()) throw new Error("the folder of the log is none");
        file = { folder, ...openFile(folder) };
      } catch (error) {
        giveUp(error);
      }
    },
    close: count,
  };
}

function openFile(folder: string): { fd: number; size: number } {
  const fd = openSync(join(folder, FILE), APPEND, 0o600);
  const { size, nlink } = fstatSync(fd);
  if (nlink === 1 && fstatSync(fd).isFile()) return { fd, size };
  closeSync(fd);
  throw new Error("the log is not a file of its own");
}

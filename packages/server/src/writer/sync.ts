// SPDX-License-Identifier: AGPL-3.0-only

import { dlopen, read } from "bun:ffi";
import { fstatSync, fsyncSync } from "node:fs";
import { getSystemErrorName } from "node:util";

export interface DurableSync {
  sync(fd: number): void;
  /** How far `sync` reaches on the volumes it was used on so far; shown in health. */
  readonly durability: "device" | "os";
}

const F_FULLFSYNC = 51;
const EINTR = 4;
const EIO = 5;
/** ENOTTY, EINVAL, ENOTSUP, EOPNOTSUPP: the volume has no full flush, as some network shares. */
const UNSUPPORTED = new Set([22, 25, 45, 102]);

/** A sync that survives a power cut. Bun's `fsyncSync` on macOS does not make the drive write (LAWS.md of the kernel). */
export function systemSync(): DurableSync {
  if (process.platform !== "darwin") return { sync: fsyncSync, durability: "device" };
  const { fcntl, __error } = dlopen("libSystem.B.dylib", { fcntl: { args: ["int", "int"], returns: "int" }, __error: { args: [], returns: "ptr" } }).symbols;
  return volumeSync((fd) => {
    for (;;) {
      if (fcntl(fd, F_FULLFSYNC) !== -1) return 0;
      const errno = read.i32(__error()!) || EIO;
      if (errno !== EINTR) return errno;
    }
  });
}

/**
 * Uses `flush`, which returns an `errno` or 0, and plain `fsync` on volumes that do not have it. The first sync on a
 * volume decides that. Later ones only fail: after a forced unmount `fsync` still reports success, and the flush does not.
 */
export function volumeSync(flush: (fd: number) => number, plain: (fd: number) => void = fsyncSync): DurableSync {
  /** By device, whether it has the full flush. */
  const volumes = new Map<number, boolean>();
  return {
    sync(fd) {
      const { dev } = fstatSync(fd);
      if (volumes.get(dev) !== false) {
        const errno = flush(fd);
        if (errno !== 0 && (volumes.has(dev) || !UNSUPPORTED.has(errno))) throw Object.assign(new Error("the full flush failed"), { errno, code: getSystemErrorName(-errno) });
        volumes.set(dev, errno === 0);
        if (errno === 0) return;
      }
      plain(fd);
    },
    get durability() { return [...volumes.values()].includes(false) ? "os" : "device"; },
  };
}

// SPDX-License-Identifier: AGPL-3.0-only

// Loaded before the shipped entry point: a drive that reports an error when BROKEN_FILE is read, once ARMED_BY exists.

import { mock } from "bun:test";
import * as fs from "node:fs";

const { existsSync, openSync, readFileSync, readSync } = { ...fs };
const { BROKEN_FILE, ARMED_BY } = process.env as Record<string, string>;
const broken = new Set<number>();
const refuse = (): void => {
  if (existsSync(ARMED_BY!)) throw Object.assign(new Error("EIO: i/o error, read"), { code: "EIO", syscall: "read", errno: -5 });
};
mock.module("node:fs", () => ({
  ...fs,
  openSync(...args: Parameters<typeof openSync>) {
    const fd = openSync(...args);
    broken[args[0] === BROKEN_FILE ? "add" : "delete"](fd);
    return fd;
  },
  readSync(...args: Parameters<typeof readSync>) {
    if (broken.has(args[0])) refuse();
    return readSync(...args);
  },
  readFileSync(...args: Parameters<typeof readFileSync>) {
    if (args[0] === BROKEN_FILE) refuse();
    return readFileSync(...args);
  },
}));

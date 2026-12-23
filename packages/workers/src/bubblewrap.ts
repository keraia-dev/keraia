// SPDX-License-Identifier: AGPL-3.0-only

// Linux: `bwrap` with namespaces of its own. A path that is not mounted does not exist inside.

import { lstatSync, readFileSync, readdirSync, readlinkSync } from "node:fs";
import { basename, join } from "node:path";
import { hashJson } from "@keraia/kernel/core";
import type { Confined, Settled } from "./confinement.ts";

/** Fixed places, never `PATH`: a stub that runs its arguments without isolation must not be found. */
export const BWRAP_PLACES = ["/usr/bin/bwrap", "/usr/local/bin/bwrap"];

const SHARED = [
  "--unshare-user", "--unshare-ipc", "--unshare-pid", "--unshare-net", "--unshare-uts", "--unshare-cgroup-try", "--disable-userns", "--cap-drop", "ALL",
  "--die-with-parent", "--new-session", "--hostname", "localhost",
  "--ro-bind", "/usr", "/usr", "--ro-bind-try", "/etc/alternatives", "/etc/alternatives", "--ro-bind-try", "/etc/ld.so.cache", "/etc/ld.so.cache",
];
const DEVICES = ["--proc", "/proc", "--dev", "/dev", "--size", String(256 * 1024 * 1024), "--tmpfs", "/tmp"];

const SYSTEM = ["/usr", "/bin", "/sbin", "/lib", "/lib64"];

/** `/bin`, `/lib` and the like are links into `/usr` on most systems and folders on some. */
function rootFolders(): string[] {
  return SYSTEM.slice(1).flatMap((path) => {
    try {
      const stat = lstatSync(path);
      return stat.isSymbolicLink() ? ["--symlink", readlinkSync(path), path] : stat.isDirectory() ? ["--ro-bind", path, path] : [];
    } catch {
      return [];
    }
  });
}

/** `programs` has no counterpart here: a worker could start what is in `/usr`, with no more rights than it has. */
export function bubblewrap(bwrap: string, { read, write, links, cwd }: Settled, tag: string, env: Readonly<Record<string, string>>, command: readonly string[]): Confined {
  const rules = [...SHARED, ...rootFolders(), ...DEVICES];
  const args = [
    ...rules,
    ...links.filter(([link]) => !SYSTEM.some((path) => link === path || link.startsWith(`${path}/`))).flatMap(([link, target]) => ["--symlink", target, link]),
    ...read.flatMap((path) => ["--ro-bind", path, path]),
    ...write.flatMap((path) => ["--bind", path, path]),
    // The empty root is writable until here, and a write to nowhere should fail, not vanish.
    "--remount-ro", "/", "--chdir", cwd,
    // Set and taken back: nobody inside gets it, but it stands in the command line of `bwrap`, where `namespaceOf` looks for it.
    "--clearenv", "--setenv", "KERAIA_RUN", tag, "--unsetenv", "KERAIA_RUN", ...Object.entries(env).flatMap(([name, value]) => ["--setenv", name, value]),
  ];
  return { command: [bwrap, ...args, "--", ...command], profile: hashJson({ rules, read: read.length, write: write.length }) };
}

/**
 * The processes of `bwrap` for one run: the one we have started, and the first one of the namespace, whose end is the end
 * of everything in it. `certain` is false while some `bwrap` is about to go: its memory and with it its command line are
 * gone already, but the kernel ends the rest of the namespace a moment later. A dead one (Z) has nobody left inside.
 */
export function namespaceOf(tag: string, bwrap: string, proc = "/proc"): { pids: number[]; certain: boolean } {
  // The kernel keeps 15 characters of a name.
  const name = basename(bwrap).slice(0, 15);
  const pids: number[] = [];
  let certain = true;
  for (const pid of readdirSync(proc)) {
    if (!/^\d+$/.test(pid)) continue;
    try {
      const [, found, state] = /^\d+ \((.*)\) (\S)/s.exec(readFileSync(join(proc, pid, "stat"), "utf8")) ?? [];
      if (found !== name || state === "Z" || state === "X") continue;
      const words = readFileSync(join(proc, pid, "cmdline"), "utf8").split("\0");
      if (words.includes(tag)) pids.push(Number(pid));
      else if (words.length === 1) certain = false;
    } catch {
      // It ended while we looked.
    }
  }
  return { pids, certain };
}

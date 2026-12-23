// SPDX-License-Identifier: AGPL-3.0-only

// A client is a program with a shell of its own that runs as the user, and what it reads was written by strangers. Its
// tools are switched off, but that is its own promise. So the system confines it as well: it may talk to the world, and
// neither to a program on this machine nor to the project. Where the system cannot do that, no client is used.
//
// macOS only: `sandbox-exec` with a profile that allows and takes back, the last rule that fits wins. A client needs too
// many services of the system to list them, so this says what is out of reach.

import { realpathSync } from "node:fs";

/** What on this machine a client may use. */
export interface Reach {
  /** Folders it may write to. */
  write: readonly string[];
  /** Ports it may connect to. */
  ports: readonly number[];
}

export interface Confinement {
  /** Folders of ours that a client may neither read nor change: the project, the one with our socket, what we remember. */
  protect?: readonly string[];
  /** Only for tests, which have a server or a record here: what every start may use besides. */
  open?: Partial<Reach>;
}

const SANDBOX_EXEC = "/usr/bin/sandbox-exec";

/** The text never contains a path: a folder named `x")) (allow default` would otherwise write its own rules. */
export function profileText({ write, protect, ports }: { write: number; protect: number; ports: readonly number[] }): string {
  const folders = (name: string, count: number) => Array.from({ length: count }, (_, i) => `(subpath (param "${name}${i}"))`).join(" ");
  return `${[
    "(version 1)", "(allow default)",
    `(deny file-write*) (allow file-write* ${folders("WRITE", write)})`,
    `(allow file-write-data (literal "/dev/null") (literal "/dev/dtracehelper") (subpath "/dev/fd"))`,
    // Name lookups go through a socket of the system. Ours, that of an SSH agent and that of Docker are of the same kind.
    `(deny network-outbound (remote unix-socket)) (allow network-outbound (literal "/private/var/run/mDNSResponder"))`,
    `(deny network* (remote ip "localhost:*"))`,
    ...ports.map((port) => `(allow network-outbound (remote ip "localhost:${port}"))`),
    // What another program does for it is not confined.
    "(deny job-creation) (deny lsopen) (deny appleevent-send)",
    // The arguments and the environment of other programs hold keys.
    "(deny signal) (allow signal (target same-sandbox)) (deny process-info*) (allow process-info* (target same-sandbox))",
    ...(protect > 0 ? [`(deny file* process-exec* ${folders("PROTECT", protect)})`] : []),
  ].join("\n")}\n`;
}

const real = (path: string): string => {
  try {
    return realpathSync.native(path);
  } catch {
    return path; // there is nothing yet
  }
};

/** The command that runs `command` confined. */
export function confined({ protect = [], open = {} }: Confinement, reach: Reach, command: readonly string[]): [program: string, ...args: string[]] {
  const write = [...reach.write, ...(open.write ?? [])];
  const ports = [...reach.ports, ...(open.ports ?? [])];
  const named = { WRITE: write.map(real), PROTECT: protect.map(real) };
  const defines = Object.entries(named).flatMap(([name, paths]) => paths.flatMap((path, i) => ["-D", `${name}${i}=${path}`]));
  return [SANDBOX_EXEC, ...defines, "-p", profileText({ write: write.length, protect: protect.length, ports }), "--", ...command];
}
